import assert from "node:assert/strict";
import { execFile, spawn as spawnChild } from "node:child_process";
import { existsSync } from "node:fs";
import { chmod, copyFile, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, relative } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";

import { fc, propertyCheck } from "@storytree/property-checks";
import { removeTemp, waitUntil } from "@storytree/test-waits";

import { appHome } from "./fixtures/github-app.mjs";
import { askedGh } from "./fixtures/asked-gh.mjs";
import { NO_ROOM, NO_ROOM_TEXT, ROOMY, TWO_ROOM, TWO_ROOM_TEXT } from "./fixtures/readings.mjs";
import { GH_WRAPPER } from "./github-app.mjs";
import { countEngines } from "./queue.mjs";
import { FACTORY, LOCAL_RUNNER, MICKS_CONFIG, poolConfig, RUNNER } from "./pool-config.mjs";
import { adoptRequests, asRun, ensureWatcher, flipDraft, forget, hand, handedOff, handOver, handThroughLibrary, HOME, homeOf, isFixSession, lookOnGitHub, main, ownerOf, onMain, failedOnQueue, projectOf, queueOutcome, queueRemovals, readFailures, readPull, reachOf, recordVerdict, remoteCommand, RESTART, boxDefaults, jobFields, readScan, scanSetup, watchOnce } from "./watch.mjs";
import * as watching from "./watch.mjs";

const at = Date.parse("2026-10-10T12:00:00Z");
const minutes = (n) => new Date(at + n * 60_000).toISOString();
const SESSION = "aaaa-session";

async function box(t, { looks = {}, board = "" } = {}) {
  const dir = await mkdtemp(join(tmpdir(), "lane-watch-"));
  t.after(() => removeTemp(dir));
  const calls = [], fixes = [], reviews = [], lines = [], live = new Set();
  let clock = at, room = true;
  const options = {
    dir, limit: 2, say: (line) => lines.push(line), now: () => clock, folders: { checkout: "/srv/shop", lanes: "/srv/lanes" },
    cutover: async () => undefined,
    look: async (pr) => looks[pr],
    stateOf: async () => "OPEN",
    storytree: async (args) => { calls.push(args); return args[0] === "noticeboard" ? board : ""; },
    viewOf: async (pr) => view(pr),
    alive: async (pid) => live.has(pid),
    room: async () => room,
    reading: async () => ROOMY,
    startFix: async (fix) => { fixes.push(fix); const pid = 1000 + fixes.length; live.add(pid); return { pid, log: `/lanes/fix-${fix.pr}-${fix.n}.log` }; },
    startReview: async (review) => { reviews.push(review); const pid = 2000 + reviews.length; live.add(pid); return { pid, log: `/lanes/review-${review.pr}-${review.n}.log` }; },
    startedAs: async ({ name }) => {
      const [, kind, pr, n] = /^(fix|review)-(\d+)-(\d+)$/.exec(name).map((part, i) => (i > 1 ? Number(part) : part));
      const [list, first] = kind === "review" ? [reviews, 2000] : [fixes, 1000];
      const i = list.findIndex((one) => one.pr === pr && one.n === n);
      if (i < 0) return undefined;
      return { ...(live.has(first + i + 1) ? { pid: first + i + 1 } : {}), log: `/lanes/${kind}-${pr}-${n}.log` };
    },
  };
  return { dir, calls, fixes, reviews, lines, live, looks, options, tick: (ms) => { clock += ms; }, noRoom: () => { room = false; } };
}

const pull = ({ state = "OPEN", head = "h1", checks = [], suites, removed = [], queued = false, mergeable = "MERGEABLE", draft = false, labels = [], cross = false, from = "storytree-ai/storytree" } = {}) => ({
  id: "PR_41", state, headRefOid: head, mergeable, ...(cross === null ? {} : { isCrossRepository: cross }), headRepository: from === null ? null : { nameWithOwner: from }, isDraft: draft, labels: { nodes: labels.map((name) => ({ name })) }, mergeQueueEntry: queued ? { state: "QUEUED" } : null,
  commits: { nodes: [{ commit: { statusCheckRollup: { contexts: { nodes: checks } }, ...(suites ? { checkSuites: { nodes: suites } } : {}) } }] },
  timelineItems: { nodes: removed },
});
const suite = (slug, { runs = 0, status = "QUEUED", conclusion = null, run = null } = {}) => ({ app: { slug }, checkRuns: { totalCount: runs }, conclusion, status, workflowRun: run === null ? null : { databaseId: run } });
const appSuites = [suite("claude"), suite("storytree-automation")];
const stuckSuites = [...appSuites, suite("github-actions", { runs: 1, status: "COMPLETED", conclusion: "STARTUP_FAILURE", run: 47900715986 }), suite("github-actions", { run: 47900813863 })];

const view = (pr, { cross = false, owner = "storytree-ai" } = {}) => ({ headRefName: `claude/pr-${pr}`, headRefOid: "0123456789abcdef0123456789abcdef01234567", isCrossRepository: cross, headRepository: { name: "storytree" }, headRepositoryOwner: { login: owner } });
const failed = { __typename: "CheckRun", name: "verify on Windows", status: "COMPLETED", conclusion: "FAILURE", detailsUrl: "https://ci/run/9" };
const passed = { __typename: "CheckRun", name: "verify", status: "COMPLETED", conclusion: "SUCCESS", detailsUrl: "https://ci/run/8" };
const sibling = { ...passed, name: "capability list" };
const red = { state: "red", head: "h1", why: "verify on Windows failed", logs: ["https://ci/run/9"], checks: ["verify on Windows"] };
const handOff = (b, pr = 41, increment = "increment_one") => hand({ ...b.options, pr, increment, session: SESSION, startWatcher: async () => {} });
const saved = async (b, pr = 41) => JSON.parse(await readFile(join(b.dir, `${pr}.json`), "utf8"));

test("4.1 · a handed-over pull request that merges closes its increment, releases its session's claims and is forgotten", async (t) => {
  const b = await box(t);
  await handOff(b);
  b.calls.length = 0;
  b.looks[41] = { state: "merged", head: "h1", title: "Say what landed in catch_up's became lines" };
  await watchOnce(b.options);
  assert.deepEqual(b.calls, [
    ["arc", "increment", "unwait", "increment_one", "--for", "event", "--reason", "PR #41 merged"],
    ["arc", "increment", "close", "increment_one", "--disposition", "landed", "--pr", "41", "--note", "Say what landed in catch_up's became lines"],
    ["workspace", "let-go", "41", "--reason", "PR #41 merged; released by the watcher", "--merged"],
  ]);
  assert.deepEqual(await readdir(b.dir), [], "the hand-off is forgotten");
  assert.equal(b.fixes.length, 0);

  await handOff(b, 43, "increment_three");
  b.calls.length = 0;
  b.looks[43] = { state: "merged", head: "h1" };
  await watchOnce(b.options);
  assert.deepEqual(b.calls, [
    ["arc", "increment", "unwait", "increment_three", "--for", "event", "--reason", "PR #43 merged"],
    ["arc", "increment", "close", "increment_three", "--disposition", "landed", "--pr", "43"],
    ["workspace", "let-go", "43", "--reason", "PR #43 merged; released by the watcher", "--merged"],
  ], "a pull request with no readable title closes as before");

  await handOff(b, 42, "increment_two");
  b.looks[42] = { state: "merged", head: "h1" };
  b.options.storytree = async (args) => { if (args[2] === "close") throw new Error("increment_two is already closed"); return ""; };
  await watchOnce(b.options);
  assert.deepEqual(await readdir(b.dir), [], "a close the library refuses is said once, not retried forever");
  assert.ok(b.lines.some((line) => line.includes("refused: increment_two is already closed")));
});

test("4.1 · readPull reads a merged pull request's title beside its state, and a merged one with no title as before", () => {
  const options = { since: minutes(-60), now: at, graceMs: 10 * 60_000 };
  assert.deepEqual(readPull({ ...pull({ state: "MERGED" }), title: "Say what landed in catch_up's became lines" }, options), { state: "merged", head: "h1", title: "Say what landed in catch_up's became lines" });
  assert.deepEqual(readPull({ ...pull({ state: "MERGED" }), title: "" }, options), { state: "merged", head: "h1" });
  assert.deepEqual(readPull({ ...pull({ state: "MERGED" }), title: null }, options), { state: "merged", head: "h1" });
});

test("4.1 · the watcher's GraphQL look asks for the pull request's own title and returns it with a merged state", { skip: process.platform !== "linux" && "platform:linux: the fake gh is a bash script" }, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "lane-watch-title-"));
  t.after(() => removeTemp(dir));
  const bin = join(dir, "bin");
  await mkdir(bin);
  const raw = { ...pull({ state: "MERGED" }), title: "Say what landed in catch_up's became lines" };
  await writeFile(join(bin, "answer.json"), JSON.stringify({ data: { repository: { pullRequest: raw } } }));
  await writeFile(join(bin, "gh"), `#!/usr/bin/env bash
for arg in "$@"; do case "$arg" in query=*) printf '%s' "\${arg#query=}" > "$(dirname "$0")/query";; esac; done
cat "$(dirname "$0")/answer.json"
`);
  await chmod(join(bin, "gh"), 0o755);
  const path = process.env.PATH;
  t.after(() => { process.env.PATH = path; });
  process.env.PATH = [bin, path].join(delimiter);
  const found = await lookOnGitHub(41, { repo: dir, since: minutes(-60), now: () => at, graceMs: 10 * 60_000 });
  const query = await readFile(join(bin, "query"), "utf8");
  let own = query.slice(query.indexOf("pullRequest(number: $pr) {") + "pullRequest(number: $pr) {".length);
  for (let flat = ""; flat !== own;) { flat = own; own = own.replace(/\{[^{}]*\}/g, ""); }
  assert.match(own, /\btitle\b/, `the pull request's own fields ask for its title: ${query}`);
  assert.deepEqual(found, { state: "merged", head: "h1", title: "Say what landed in catch_up's became lines" });
});

test("4.2 · a red check, or the queue's ejection the requeue left out, is red; a pending, queued or older ejection is not", () => {
  const options = { since: minutes(-60), now: at, graceMs: 10 * 60_000 };
  assert.deepEqual(readPull(pull({ state: "MERGED" }), options), { state: "merged", head: "h1" });
  assert.deepEqual(readPull(pull({ state: "CLOSED" }), options), { state: "closed", head: "h1" });
  assert.deepEqual(readPull(pull({ checks: [passed, failed] }), options), red);
  assert.equal(readPull(pull({ checks: [passed, { ...failed, status: "IN_PROGRESS", conclusion: null }] }), options).state, "pending");
  const ejected = { createdAt: minutes(-20), reason: "failed_checks" };
  assert.deepEqual(readPull(pull({ checks: [passed], removed: [ejected] }), options),
    { state: "red", head: "h1", why: "the merge queue removed it (failed_checks) and did not take it back", logs: [], checks: [], removedAt: minutes(-20) });
  assert.equal(readPull(pull({ checks: [passed], removed: [ejected], queued: true }), options).state, "pending", "requeued");
  assert.equal(readPull(pull({ checks: [passed], removed: [{ ...ejected, createdAt: minutes(-5) }] }), options).state, "pending", "the requeue's grace");
  assert.equal(readPull(pull({ checks: [passed], removed: [{ ...ejected, createdAt: minutes(-90) }] }), options).state, "pending", "before the hand-off");
  assert.equal(readPull(pull({ checks: [passed], removed: [{ ...ejected, reason: "merged" }] }), options).state, "pending");
});

test("4.2 · a red pull request starts exactly one fix session at a time, and only with an engine slot free", async (t) => {
  const b = await box(t);
  await handOff(b);
  b.looks[41] = red;
  b.noRoom();
  await watchOnce(b.options);
  assert.equal(b.fixes.length, 0, "no slot, no fix");
  assert.equal(b.calls.filter(([, , verb]) => verb === "unwait").length, 0, "and the increment stays waiting");
  b.options.room = async () => true;
  await watchOnce(b.options);
  await watchOnce(b.options);
  assert.equal(b.fixes.length, 1, "one fix session while it runs");
  assert.deepEqual(b.calls.at(-1), ["arc", "increment", "unwait", "increment_one", "--for", "event", "--reason", "PR #41 went red: a fix session starts on it"], "the fix session may claim it, and its history says why");
  const [fix] = b.fixes;
  assert.equal(fix.pr, 41); assert.equal(fix.increment, "increment_one"); assert.equal(fix.n, 1);
  assert.match(fix.brief, /verify on Windows failed/); assert.match(fix.brief, /https:\/\/ci\/run\/9/);
  assert.match(fix.brief, /stale branch/); assert.match(fix.brief, /watch\.mjs hand 41 increment_one/);
  assert.match(fix.brief, /Work from \/srv\/shop and follow/, "it works from this machine's own checkout");
  b.live.clear();
  b.looks[41] = { state: "pending", head: "h2" };
  await watchOnce(b.options);
  assert.equal(b.fixes.length, 1, "a fix that pushed is judged on its new head");
  b.looks[41] = { ...red, head: "h2" };
  await watchOnce(b.options);
  assert.equal(b.fixes.length, 2);
});

test("4.8 · a pull request that conflicts with main is red with every check green, and its fix session is told to merge main", async (t) => {
  const options = { since: minutes(-60), now: at, graceMs: 10 * 60_000 };
  const conflicting = readPull(pull({ checks: [passed], mergeable: "CONFLICTING" }), options);
  assert.equal(conflicting.state, "red");
  assert.match(conflicting.why, /conflicts with main/);
  assert.equal(readPull(pull({ checks: [passed], mergeable: "UNKNOWN" }), options).state, "pending", "not yet computed");
  assert.match(readPull(pull({ checks: [passed, failed], mergeable: "CONFLICTING" }), options).why, /verify on Windows failed/, "a failed check still says which");

  const b = await box(t);
  await handOff(b);
  b.looks[41] = conflicting;
  await watchOnce(b.options);
  assert.equal(b.fixes.length, 1);
  assert.match(b.fixes[0].brief, /conflicts with main/);
  assert.match(b.fixes[0].brief, /merge\s+origin\/main/);
});

test("4.3 · past its fix limit the watcher starts a review session, never a third fix, and at its cap writes an owner wait with the PR, the logs and the last review's summary", async (t) => {
  const b = await box(t);
  await handOff(b);
  b.looks[41] = red;
  for (let round = 0; round < 3; round++) { await watchOnce(b.options); b.live.clear(); }
  assert.equal(b.fixes.length, 2, "two fix sessions, then no third");
  assert.equal(b.reviews.length, 1, "an independent review instead");
  assert.ok(!b.calls.some(([, , verb, , , waitFor]) => verb === "wait" && waitFor === "owner"), "no owner wait below the cap");
  for (const piece of ["#41", "increment_one", "https://ci/run/9", "/lanes/fix-41-1.log", "/lanes/fix-41-2.log", "watch.mjs verdict 41", "Work from /srv/shop."]) assert.ok(b.reviews[0].brief.includes(piece), piece);
  for (let round = 0; round < 3; round++) {
    if ((await saved(b)).fixes.at(-1).review) await recordVerdict({ dir: b.dir, pr: 41, kind: "fix", summary: `the cache test reads a stale key (${round})` });
    await watchOnce(b.options); b.live.clear();
  }
  await watchOnce(b.options);
  assert.deepEqual([b.fixes.length, b.reviews.length], [4, 2], "fix, fix, review, fix, review, fix: six sessions");
  const wait = b.calls.at(-1);
  assert.deepEqual(wait.slice(0, 6), ["arc", "increment", "wait", "increment_one", "--for", "owner"]);
  assert.equal(wait[6], "--note");
  for (const piece of ["PR #41", "verify on Windows failed", "https://ci/run/9", "/lanes/fix-41-1.log", "/lanes/review-41-5.log", "the cache test reads a stale key"]) assert.ok(wait[7].includes(piece), piece);
  assert.deepEqual(await readdir(b.dir), [], "the hand-off is forgotten once the owner has it");
});

test("4.37 · a review session's one verdict decides the red: retried, retried after queueing the flaky test's investigation, fixed again, or put to the owner by its question", async (t) => {
  const retried = async (kind) => {
    const b = await box(t);
    const reruns = [];
    b.options.rerun = async (one) => { reruns.push(one.id); };
    await handOff(b);
    b.looks[41] = flaky({ outside: false });
    for (let round = 0; round < 3; round++) { await watchOnce(b.options); b.live.clear(); }
    assert.equal(b.reviews.length, 1);
    assert.match(b.reviews[0].brief, /`pnpm storytree health investigate --test "<title>" --unit <packages\/x> --seen "PR #41 at <head>" --evidence "[^`]*" --found "[^`]*" --increment increment_one`/);
    assert.doesNotMatch(b.reviews[0].brief, /arc increment new|arc_1a42179de853/);
    await recordVerdict({ dir: b.dir, pr: 41, kind, summary: "random timing on a loaded runner" });
    await watchOnce(b.options);
    assert.deepEqual(reruns, [5], `${kind}: its failed runs are rerun`);
    assert.deepEqual([b.fixes.length, b.reviews.length], [2, 1], `${kind}: no model session for the retry`);
    await watchOnce(b.options);
    assert.deepEqual(reruns, [5], "a look before the rerun's run has started does nothing again");
    b.looks[41] = flaky({ outside: false, run: 6 });
    await watchOnce(b.options);
    assert.equal(b.reviews.length, 2, "red again after the retry: reviewed again");
  };
  await retried("flake");
  await retried("elsewhere");

  const fixed = await box(t);
  await handOff(fixed);
  fixed.looks[41] = red;
  for (let round = 0; round < 3; round++) { await watchOnce(fixed.options); fixed.live.clear(); }
  await recordVerdict({ dir: fixed.dir, pr: 41, kind: "fix", summary: "the PR's own parser drops the last line" });
  await watchOnce(fixed.options);
  assert.equal(fixed.fixes.length, 3, "a fix the review judged a session can make");
  assert.match(fixed.fixes[2].brief, /the PR's own parser drops the last line/);

  const asked = await box(t);
  await handOff(asked);
  asked.looks[41] = red;
  for (let round = 0; round < 3; round++) { await watchOnce(asked.options); asked.live.clear(); }
  await recordVerdict({ dir: asked.dir, pr: 41, kind: "owner", summary: "it needs a paid runner", question: "question_abc" });
  asked.noRoom();
  asked.calls.length = 0;
  await watchOnce(asked.options);
  assert.equal(asked.fixes.length, 2, "no session after the owner's question");
  assert.deepEqual(asked.calls.find(([, , verb]) => verb === "unwait"), ["arc", "increment", "unwait", "increment_one", "--for", "event", "--reason", "PR #41 waits on the owner's answer to question_abc"], "its event wait is cleared, saying why");
  assert.ok(!asked.calls.some(([, , verb, , , waitFor]) => verb === "wait" && waitFor === "owner"), "the review's question holds it, not an owner wait");
  assert.deepEqual(asked.calls.at(-1), ["workspace", "let-go", "41", "--reason", "PR #41 waits on the owner's answer to question_abc; released by the watcher"]);
  assert.deepEqual(await readdir(asked.dir), [], "the hand-off is dropped");

  const silent = await box(t);
  await handOff(silent);
  silent.looks[41] = red;
  for (let round = 0; round < 4; round++) { await watchOnce(silent.options); silent.live.clear(); }
  assert.deepEqual([silent.fixes.length, silent.reviews.length], [2, 2], "a review that ended with no verdict is reviewed again");

  const outs = [];
  const b = await box(t);
  await handOff(b);
  const at = (args) => main(args, { ...b.options, out: (line) => outs.push(line) });
  assert.equal(await at(["verdict", "41", "fix", "--summary", "early"]), 1, "no review to record a verdict on");
  b.looks[41] = red;
  for (let round = 0; round < 3; round++) { await watchOnce(b.options); b.live.clear(); }
  assert.equal(await at(["verdict", "41", "maybe", "--summary", "unsure"]), 2, "one of the four verdicts only");
  assert.equal(await at(["verdict", "41", "owner", "--summary", "needs him"]), 1, "an owner verdict names its question");
  assert.equal(await at(["verdict", "41", "elsewhere", "--summary", "3.19 is slow on Windows", "--queued", "increment_slow"]), 0);
  assert.match(b.reviews[0].brief, /verdict 41 elsewhere --summary "<why>" --queued <the investigation it names>/, "the review brief names --queued");
  assert.doesNotMatch(b.reviews[0].brief, /--parked/, "and never the old name");
  assert.match(b.reviews[0].brief, /Queue that test's one investigation/);
  assert.deepEqual((await saved(b)).fixes.at(-1).verdict, { kind: "elsewhere", summary: "3.19 is slow on Windows", queued: "increment_slow" });
});

test("4.37 · a verdict's old --parked flag is still accepted and recorded in the same queued field", async (t) => {
  const old = await box(t);
  await handOff(old);
  old.looks[41] = red;
  for (let round = 0; round < 3; round++) { await watchOnce(old.options); old.live.clear(); }
  const viaOld = (args) => main(args, { ...old.options, out: () => {} });
  assert.equal(await viaOld(["verdict", "41", "elsewhere", "--summary", "3.19 is slow on Windows", "--parked", "increment_slow"]), 0, "the old --parked is still accepted");
  assert.deepEqual((await saved(old)).fixes.at(-1).verdict, { kind: "elsewhere", summary: "3.19 is slow on Windows", queued: "increment_slow" }, "into the same recorded field");
});

test("4.37 · a review's elsewhere verdict that queued an investigation is logged as queued, never parked", async (t) => {
  const said = await box(t);
  said.options.rerun = async () => {};
  await handOff(said);
  said.looks[41] = flaky({ outside: false });
  for (let round = 0; round < 3; round++) { await watchOnce(said.options); said.live.clear(); }
  await recordVerdict({ dir: said.dir, pr: 41, kind: "elsewhere", summary: "slow", queued: "increment_slow" });
  await watchOnce(said.options);
  assert.ok(said.lines.some((line) => line.includes("a test elsewhere (queued as increment_slow)")), said.lines.join("\n"));
  assert.ok(!said.lines.some((line) => line.includes("parked as")), "never the old wording");
});

test("4.69 · a fix session's brief has it read the arc's open questions before raising one, raise nothing when one asks the same choice, name the one it replaces otherwise, and record the question it raised or found", async (t) => {
  const b = await box(t);
  await handOff(b);
  b.looks[41] = red;
  await watchOnce(b.options);
  const { brief } = b.fixes[0];
  assert.match(brief, /pnpm storytree question list --arc <arc>/, "it reads the arc's open questions first");
  assert.match(brief, /same choice/, "a question already asking the same choice is named as the case");
  assert.match(brief, /raise nothing/i, "and nothing is raised for it");
  assert.match(brief, /--replaces <question>/, "a question it replaces is named");
  assert.match(brief, /watch\.mjs verdict 41 owner --summary "[^"]+" --question <question>/, "the raised or found question is recorded as an owner verdict");
});

test("4.69 · an owner verdict from an ordinary fix session on a red pull request starts no further session, clears the event wait naming the question and lets the claims go; any other verdict from it is refused", async (t) => {
  const b = await box(t);
  await handOff(b);
  b.looks[41] = red;
  await watchOnce(b.options);
  assert.equal(b.fixes.length, 1);
  assert.equal(b.fixes[0].review, undefined);
  await assert.rejects(recordVerdict({ dir: b.dir, pr: 41, kind: "fix", summary: "x" }), /no review session/, "a fix session gives only the owner's verdict");
  await assert.rejects(recordVerdict({ dir: b.dir, pr: 41, kind: "flake", summary: "x" }), /no review session/);
  await recordVerdict({ dir: b.dir, pr: 41, kind: "owner", summary: "it needs a paid runner", question: "question_abc" });
  b.live.clear();
  b.calls.length = 0;
  await watchOnce(b.options);
  assert.deepEqual([b.fixes.length, b.reviews.length], [1, 0], "no further fix or review session while it is red");
  assert.deepEqual(b.calls.find(([, , verb]) => verb === "unwait"), ["arc", "increment", "unwait", "increment_one", "--for", "event", "--reason", "PR #41 waits on the owner's answer to question_abc"], "its event wait is cleared, saying why");
  assert.deepEqual(b.calls.at(-1), ["workspace", "let-go", "41", "--reason", "PR #41 waits on the owner's answer to question_abc; released by the watcher"]);
  assert.deepEqual(await readdir(b.dir), [], "the hand-off is dropped");
});

const reading = (change) => readPull(pull(change), { since: minutes(-60), now: at, graceMs: 10 * 60_000 });
const askedOwner = async (t, { cap } = {}) => {
  const b = await box(t);
  b.enqueued = [];
  b.options.enqueue = async (id, head) => { b.enqueued.push([id, head]); };
  if (cap) b.options.cap = cap;
  await handOff(b);
  b.looks[41] = red;
  await watchOnce(b.options);
  await recordVerdict({ dir: b.dir, pr: 41, kind: "owner", summary: "it needs a paid runner", question: "question_abc" });
  b.calls.length = 0;
  return b;
};
const endedOnTheQuestion = async (b) => {
  assert.deepEqual(b.calls, [
    ["arc", "increment", "unwait", "increment_one", "--for", "event", "--reason", "PR #41 waits on the owner's answer to question_abc"],
    ["workspace", "let-go", "41", "--reason", "PR #41 waits on the owner's answer to question_abc; released by the watcher"],
  ], "its event wait is cleared naming the question and its claims let go: no owner wait, and not back on its arc");
  assert.deepEqual([b.fixes.length, b.reviews.length, b.enqueued], [1, 0, []], "no further session, and nothing put into the merge queue");
  assert.deepEqual(await readdir(b.dir), [], "the hand-off is dropped");
};
const draft = () => reading({ head: "h2", checks: [passed], draft: true });

test("16.16 · an owner verdict ends the hand-off at the next look after its session ends, and not before, while the pull request is a draft reading pending", async (t) => {
  const b = await askedOwner(t);
  b.looks[41] = draft();
  assert.deepEqual(b.looks[41], { state: "pending", head: "h2" });
  await watchOnce(b.options);
  assert.deepEqual(b.calls, [], "a session still running is left to end first");
  b.live.clear();
  await watchOnce(b.options);
  await endedOnTheQuestion(b);
  assert.doesNotMatch(b.lines.join("\n"), /still red/, "a pending pull request is not logged as red");
});

test("16.16 · an owner verdict ends the hand-off while the pull request reads green outside the merge queue, and does not enqueue it", async (t) => {
  const b = await askedOwner(t);
  b.looks[41] = reading({ checks: [passed] });
  assert.deepEqual(b.looks[41], { state: "pending", head: "h1", stranded: "PR_41" });
  b.live.clear();
  await watchOnce(b.options);
  await endedOnTheQuestion(b);
  assert.doesNotMatch(b.lines.join("\n"), /still red/, "a green pull request is not logged as red");
});

test("16.16 · an owner verdict ends the hand-off of a pull request the merge queue removed, and does not put it back", async (t) => {
  const b = await askedOwner(t);
  b.looks[41] = reading({ checks: [{ ...passed, completedAt: minutes(-60) }], removed: [{ createdAt: minutes(-20), reason: "failed_checks" }] });
  assert.deepEqual([b.looks[41].state, b.looks[41].requeue], ["red", "PR_41"]);
  b.live.clear();
  await watchOnce(b.options);
  await endedOnTheQuestion(b);
});

test("16.16 · an owner verdict on a hand-off held past three days ends it on the question, not back on its arc", async (t) => {
  const b = await askedOwner(t);
  b.tick(3 * 86_400_000 + 60_000);
  b.looks[41] = draft();
  b.live.clear();
  await watchOnce(b.options);
  await endedOnTheQuestion(b);
  assert.doesNotMatch(b.lines.join("\n"), /still red/, "a pending pull request is not logged as red");
});

test("16.16 · an owner verdict from the session that reaches the session cap ends the hand-off on the question, with no owner wait", async (t) => {
  const b = await askedOwner(t, { cap: 1 });
  b.live.clear();
  await watchOnce(b.options);
  await endedOnTheQuestion(b);
});

test("16.16 · an owner verdict ends a hand-off that conflicts with main with its sessions spent on the question, not back on its arc", async (t) => {
  const b = await askedOwner(t, { cap: 1 });
  b.looks[41] = conflictOn("h1");
  b.live.clear();
  await watchOnce(b.options);
  await endedOnTheQuestion(b);
});

test("16.16 · a pull request that merged after an owner verdict still closes its increment as landed", async (t) => {
  const b = await askedOwner(t);
  b.looks[41] = reading({ state: "MERGED" });
  b.live.clear();
  await watchOnce(b.options);
  assert.deepEqual(b.calls, [
    ["arc", "increment", "unwait", "increment_one", "--for", "event", "--reason", "PR #41 merged"],
    ["arc", "increment", "close", "increment_one", "--disposition", "landed", "--pr", "41"],
    ["workspace", "let-go", "41", "--reason", "PR #41 merged; released by the watcher", "--merged"],
  ]);
  assert.deepEqual(await readdir(b.dir), [], "the hand-off is dropped");
});

test("16.16 · a pull request whose head is not on its repository keeps its own handling despite an owner verdict", async (t) => {
  const b = await askedOwner(t);
  b.looks[41] = reading({ checks: [passed], cross: true, from: "mallory/storytree" });
  assert.equal(b.looks[41].state, "foreign");
  b.live.clear();
  await watchOnce(b.options);
  assert.deepEqual(b.calls, [
    ["arc", "increment", "unwait", "increment_one", "--for", "event", "--reason", `PR #41's head is not on ${HOME}`],
    ["workspace", "let-go", "41", "--reason", `PR #41's head is not on ${HOME}; released by the watcher`],
  ], "cleared and let go for the head, not for the question");
  assert.deepEqual([b.fixes.length, b.reviews.length, b.enqueued], [1, 0, []]);
  assert.deepEqual(await readdir(b.dir), [], "the hand-off is dropped");
});

test("16.16 · a pull request whose increment closed withdrawn is held off the merge queue despite an owner verdict", async (t) => {
  const b = await askedOwner(t);
  const withheld = [];
  b.options.disposition = async () => "withdrawn";
  b.options.withhold = async (pr, repo) => { withheld.push([pr, repo]); };
  b.looks[41] = draft();
  b.live.clear();
  await watchOnce(b.options);
  assert.deepEqual(withheld, [[41, HOME]], "held and dequeued");
  assert.deepEqual(b.calls, [["workspace", "let-go", "41", "--reason", "PR #41 is not watched: increment_one closed withdrawn; released by the watcher"]], "let go for the withdrawal, not for the question");
  assert.deepEqual([b.fixes.length, b.reviews.length, b.enqueued], [1, 0, []]);
  assert.deepEqual(await readdir(b.dir), [], "the hand-off is dropped");
});

test("16.16 · the watcher's log names the pull request an owner verdict ends and the question it waits on, saying a green one is green and a draft pending", async (t) => {
  for (const [look, state] of [[draft(), "pending"], [reading({ checks: [passed] }), "green"]]) {
    const b = await askedOwner(t);
    b.looks[41] = look;
    b.live.clear();
    await watchOnce(b.options);
    assert.match(b.lines.join("\n"), new RegExp(`PR #41\\b.*\\b${state}\\b.*question_abc`), `${state}: said in the log`);
  }
});

test("4.12 · a pull request that conflicts with main past the fix limit gets one more fix session, and no owner wait", async (t) => {
  const b = await box(t);
  await handOff(b);
  b.looks[41] = red;
  for (let round = 0; round < 2; round++) { await watchOnce(b.options); b.live.clear(); }
  assert.equal(b.fixes.length, 2);
  const conflict = readPull(pull({ checks: [passed], mergeable: "CONFLICTING" }), { since: minutes(-60), now: at, graceMs: 0 });
  b.looks[41] = conflict;
  await watchOnce(b.options);
  assert.equal(b.fixes.length, 3, "a merge needs a session, not the owner");
  assert.match(b.fixes[2].brief, /conflicts with main/);
  assert.deepEqual(b.calls.at(-1), ["arc", "increment", "unwait", "increment_one", "--for", "event", "--reason", "PR #41 went red: a fix session starts on it"], "the merge session may claim it");
  assert.ok(!b.calls.some(([, , verb, , , waitFor]) => verb === "wait" && waitFor === "owner"));
  b.live.clear();
  await watchOnce(b.options);
  assert.equal(b.fixes.length, 3, "and only one more");
  assert.ok(!b.calls.some(([, , verb, , , waitFor]) => verb === "wait" && waitFor === "owner"), "a merge never waits on the owner (4.20)");
});

test("4.58 · a watcher killed while it starts a fix session finds on restart whether the session started: one that did is adopted and counted, never started twice; one that did not starts then", async (t) => {
  const b = await box(t);
  await handOff(b);
  b.looks[41] = red;
  const start = b.options.startFix;
  b.options.startFix = async (fix) => { await start(fix); throw new Error("killed"); };
  await assert.rejects(watchOnce(b.options), /killed/);
  b.options.startFix = start;
  await watchOnce(b.options);
  assert.equal(b.fixes.length, 1, "the session it started is not started again");
  const record = await saved(b);
  assert.deepEqual([record.fixing, record.fixes.length, record.fixes[0].log, record.fixes[0].head], [{ pid: 1001 }, 1, "/lanes/fix-41-1.log", "h1"]);
  assert.ok(b.lines.some((line) => /PR #41: fix session 1 had started before the watcher stopped/.test(line)), b.lines.join("\n"));

  const c = await box(t);
  await handOff(c);
  c.looks[41] = red;
  c.options.startFix = async () => { throw new Error("killed"); };
  await assert.rejects(watchOnce(c.options), /killed/);
  c.options.startFix = async (fix) => { c.fixes.push(fix); c.live.add(1001); return { pid: 1001, log: `/lanes/fix-${fix.pr}-${fix.n}.log` }; };
  await watchOnce(c.options);
  assert.deepEqual(c.fixes.map((fix) => fix.n), [1], "it starts once the restart finds it never did");
  assert.deepEqual((await saved(c)).fixes.map((fix) => fix.pid), [1001]);
  assert.ok(c.lines.some((line) => /PR #41: fix session 1 never started before the watcher stopped/.test(line)), c.lines.join("\n"));
});

test("4.4 · a hand-off on disk survives a watcher restart, and handing back keeps its fix count", async (t) => {
  const b = await box(t);
  await handOff(b);
  b.looks[41] = red;
  await watchOnce(b.options);
  assert.equal(b.fixes.length, 1);
  await watchOnce({ ...b.options });
  assert.equal(b.fixes.length, 1, "the running fix session is still counted");
  await handOff(b);
  assert.equal((await saved(b)).fixes.length, 1, "handed back, its fix count stands");
  b.live.clear();
  await watchOnce({ ...b.options });
  assert.equal(b.fixes.length, 2);
  assert.equal(b.fixes[1].n, 2);
});

test("4.5 · a hand-off parks the increment on an event wait and starts the watcher only when none runs; the watcher is no engine", async (t) => {
  const b = await box(t);
  let started = 0;
  await hand({ ...b.options, pr: 41, increment: "increment_one", session: SESSION, startWatcher: async () => { started++; } });
  assert.equal(b.calls.length, 1);
  assert.deepEqual(b.calls[0].slice(0, 6), ["arc", "increment", "wait", "increment_one", "--for", "event"]);
  assert.match(b.calls[0][7], /PR #41/);
  assert.deepEqual(b.calls[0].slice(8), ["--check-back", minutes(3 * 24 * 60).slice(0, 10)], "an event wait needs its check-back day");
  assert.equal(started, 1);
  const record = await saved(b);
  assert.equal(record.pr, 41); assert.equal(record.increment, "increment_one"); assert.equal(record.session, SESSION);
  assert.equal(record.handedAt, minutes(0));

  const pidFile = join(b.dir, "watch.pid"), spawned = [];
  const procs = { 7: "node /repo/packages/agent-pool/src/watch.mjs run", 8: "vim notes" };
  const start = (pid) => ensureWatcher({ pidFile, argsOf: async (p) => procs[p] ?? "", spawn: async () => { spawned.push(pid); return pid; } });
  await writeFile(pidFile, "7\n");
  assert.equal(await start(9), false, "a live watcher holds the pid file");
  await writeFile(pidFile, "8\n");
  assert.equal(await start(9), true, "a reused pid does not");
  assert.deepEqual(spawned, [9]);
  assert.equal(countEngines(`  7     1 ${procs[7]}`), 0, "it takes no engine slot");
});

test("4.7 · a session on any machine hands over: on the box directly, elsewhere over ssh with its own session id, refusing plainly when the watcher is out of reach", async () => {
  const handed = [], sshed = [];
  const local = async (args) => { handed.push(args); };
  const ok = async (args) => { sshed.push(args); return "PR #41 handed to the watcher\nClose out with: pnpm storytree session close-out --safe yes --why \"PR #41 open and green, handed to the watcher\"\n"; };
  assert.equal((await handOver({ pr: 41, increment: "increment_one", session: SESSION, onBox: true, local, remote: ok })).code, 0);
  assert.deepEqual(handed, [["hand", "41", "increment_one", "--session", SESSION]]);
  assert.equal(sshed.length, 0, "the box hands over without ssh");

  const away = await handOver({ pr: 41, increment: "increment_one", session: SESSION, onBox: false, local, remote: ok });
  assert.equal(away.code, 0);
  assert.deepEqual(sshed, [["hand", "41", "increment_one", "--session", SESSION]], "the laptop's own session id travels, so the watcher releases its claims");
  assert.equal(away.lines.join("\n").match(/close-out --safe yes/g)?.length, 1, "the box's own words are relayed, with the close-out line said once");

  const down = await handOver({ pr: 41, increment: "increment_one", session: SESSION, onBox: false, local,
    remote: async () => { throw new Error("ssh: connect to host box port 22: Connection timed out"); } });
  assert.equal(down.code, 1);
  assert.match(down.lines.join("\n"), /could not reach the pool's watcher.*Connection timed out/s);
  assert.match(down.lines.join("\n"), /wait for the merge yourself/i, "the session falls back to landing it itself");

  const nobody = await handOver({ pr: 41, increment: "increment_one", session: "", onBox: false, local, remote: ok });
  assert.equal(nobody.code, 1, "with no session id the watcher could not release the session's claims");
  assert.equal(sshed.length, 1);
});

test("4.30 · a session ssh cannot reach the box from hands over through the library, and the box's watcher takes it once", async (t) => {
  const written = [];
  const library = async (args) => { written.push(args); return args[1] === "hold" ? "Held for PR #41 until it merges or closes: increment_one." : ""; };
  const noSsh = async () => { throw new Error("spawn ssh ENOENT"); };
  const away = await handOver({ pr: 41, increment: "increment_one", session: SESSION, keepOpen: true, onBox: false, local: async () => {}, remote: noSsh,
    library: (request) => handThroughLibrary({ ...request, branch: "claude/pr-41", storytree: library, now: () => at }) });
  assert.equal(away.code, 0, "a cloud session with no ssh still hands over");
  assert.match(away.lines.join("\n"), /through the library/);
  assert.match(away.lines.join("\n"), /close-out --safe yes/);
  assert.deepEqual(written[0].slice(0, 6), ["arc", "increment", "wait", "increment_one", "--for", "event"]);
  assert.deepEqual(written[0].slice(8), ["--check-back", minutes(3 * 24 * 60).slice(0, 10)]);
  assert.deepEqual(written[1], ["workspace", "hold", "41", "--holder", SESSION, "--branch", "claude/pr-41", "--increment", "increment_one"],
    "its claims are held for the pull request before the session closes out");

  const b = await box(t);
  const waits = ["2 waits for you or an outside event:",
    `  - event  ${written[0][7]} — increment_one  The one, on arc_a  An arc; check back 2026-10-13`,
    "  - event  PR #40 is open and green and handed to the pool's watcher, which closes this on its merge or starts a fix session on a red. — increment_zero  The zero, on arc_a  An arc; check back 2026-10-13",
    ""].join("\n");
  b.options.storytree = async (args) => { b.calls.push(args); return args[1] === "waits" ? waits : ""; };
  await adoptRequests(b.options);
  const record = await saved(b);
  assert.equal(record.increment, "increment_one"); assert.equal(record.session, SESSION); assert.equal(record.keepOpen, true);
  assert.deepEqual(await readdir(b.dir), ["41.json"], "a wait the box's own hand-over wrote is not a request");
  b.tick(60_000);
  await adoptRequests(b.options);
  assert.equal((await saved(b)).handedAt, minutes(0), "a request already taken is not taken again");

  b.looks[41] = { state: "merged", head: "h1" };
  b.calls.length = 0;
  await watchOnce(b.options);
  assert.ok(!b.calls.some(([, , verb]) => verb === "close"), "kept open, as the session asked");
  assert.ok(b.calls.some(([, verb, pr]) => verb === "let-go" && pr === "41"));

  const closedCalls = [];
  const closed = await handOver({ pr: 42, increment: "increment_two", session: SESSION, onBox: false, local: async () => {}, remote: noSsh,
    library: (request) => handThroughLibrary({ ...request, branch: "claude/pr-42", head: "42".repeat(20), now: () => at,
      storytree: async (args) => { closedCalls.push(args); if (args[0] === "health") return ""; throw new Error("increment_two is closed, and waits for nothing"); } }) });
  assert.equal(closed.code, 1);
  assert.match(closed.lines.join("\n"), /waits for nothing.*wait for the merge yourself/is, "a request the library refuses falls back to landing it yourself");
  assert.deepEqual(closedCalls.map((args) => args.slice(0, 4)), [["health", "contracts", "increment_two", "--commit"], ["arc", "increment", "wait", "increment_two"]]);
  assert.equal(closedCalls[0][4], "42".repeat(20));
});

test("4.10 · a watcher whose code changes between two looks ends with the restart code, starting no fix session, and its keeper starts it again", async (t) => {
  const b = await box(t);
  await handOff(b);
  b.looks[41] = { state: "pending", head: "h1" };
  let version = "tree-a", looks = 0;
  const watching = { ...b.options, loopPidFile: join(b.dir, "watch-loop.pid"), pid: 7, argsOf: async () => "",
    codeVersion: async () => version,
    look: async (pr) => { looks++; return b.looks[pr]; },
    sleep: async () => { version = "tree-b"; b.looks[41] = red; } };
  assert.equal(await main(["watch"], watching), RESTART);
  assert.equal(looks, 1, "it looked once, on the code it started with");
  assert.equal(b.fixes.length, 0, "no fix session is started after the change");
  assert.match(b.lines.join("\n"), /tree-a → tree-b/);

  const ends = [RESTART, 0, 1], slept = [];
  const kept = await main(["run"], { ...watching, pidFile: join(b.dir, "watch.pid"), sleep: async (ms) => { slept.push(ms); },
    intervalMs: 60_000, loop: async () => ends.shift() });
  assert.equal(kept, 1);
  assert.deepEqual(ends, [], "the loop ran three times");
  assert.deepEqual(slept, [60_000], "only an unexpected end waits before starting again");

  const home = await mkdtemp(join(tmpdir(), "lane-watch-home-"));
  t.after(() => removeTemp(home));
  const repo = join(home, "code", "storytree03", "factory");
  await mkdir(join(home, ".storytree"), { recursive: true });
  await writeFile(join(home, ".storytree", "agent-pool.json"), JSON.stringify({ checkout: "~/code/storytree03" }));
  const git = (...args) => promisify(execFile)("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: repo });
  const commit = async (path, text) => {
    await mkdir(join(repo, path, ".."), { recursive: true });
    await writeFile(join(repo, path), text);
    await git("add", "-A");
    await git("commit", "-qm", path);
  };
  await mkdir(repo, { recursive: true });
  await git("init", "-q", "..");
  await commit(`${RUNNER}/watch.mjs`, "watcher v1");
  await commit("../packages/dev-loop/src/test-runner.mjs", "tests v1");
  const merges = [() => commit("../packages/dev-loop/src/test-runner.mjs", "tests v2"),
    () => commit(`${RUNNER}/watch.mjs`, "watcher v2")];
  looks = 0;
  b.looks[41] = { state: "pending", head: "h1" };
  const { codeVersion: _, ...unpinned } = watching;
  assert.equal(await main(["watch"], { ...unpinned, home, codeRepo: repo,
    sleep: async () => { assert.ok(merges.length, "it restarts once its own code changes"); await merges.shift()(); } }), RESTART);
  assert.equal(looks, 2, "the test runner changed: it looked again; then its own code changed: it restarted");

  await commit("../packages/claude-code-mod/src/index.mjs", "mod v1"), await commit("../packages/library/src/index.ts", "library v1");
  const packageMerges = [() => commit("../packages/library/src/index.ts", "library v2"), () => commit("../packages/claude-code-mod/src/index.mjs", "mod v2")];
  looks = 0;
  assert.equal(await main(["watch"], { ...unpinned, home, codeRepo: repo,
    sleep: async () => { assert.ok(packageMerges.length, "it restarts once a package it loads at start changes"); await packageMerges.shift()(); } }), RESTART);
  assert.equal(looks, 2, "the library changed: it looked again; then a package it loads at start changed: it restarted");

  await commit(`${RUNNER}/node-watch.mjs`, "node look v1");
  const nodeMerges = [() => commit(`${RUNNER}/node-watch.mjs`, "node look v2")];
  looks = 0;
  assert.equal(await main(["watch"], { ...unpinned, home, codeRepo: repo,
    sleep: async () => { assert.ok(nodeMerges.length, "it restarts once its node look changes"); await nodeMerges.shift()(); } }), RESTART);
  assert.equal(looks, 1, "its node look changed: it restarted");

  await commit(`${RUNNER}/security-brief.mjs`, "security brief v1");
  const briefMerges = [() => commit(`${RUNNER}/security-brief.mjs`, "security brief v2")];
  looks = 0;
  assert.equal(await main(["watch"], { ...unpinned, home, codeRepo: repo,
    sleep: async () => { assert.ok(briefMerges.length, "it restarts once its security brief changes"); await briefMerges.shift()(); } }), RESTART);
  assert.equal(looks, 1, "its security brief changed: it restarted");

  await commit(`${RUNNER}/merge-queue.mjs`, "merge queue v1");
  const queueMerges = [() => commit(`${RUNNER}/merge-queue.mjs`, "merge queue v2")];
  looks = 0;
  assert.equal(await main(["watch"], { ...unpinned, home, codeRepo: repo,
    sleep: async () => { assert.ok(queueMerges.length, "it restarts once its merge-queue steps change"); await queueMerges.shift()(); } }), RESTART);
  assert.equal(looks, 1, "its merge-queue steps changed: it restarted");

  await commit(`${RUNNER}/flake-retry.mjs`, "flake retry v1");
  const retryMerges = [() => commit(`${RUNNER}/flake-retry.mjs`, "flake retry v2")];
  looks = 0;
  assert.equal(await main(["watch"], { ...unpinned, home, codeRepo: repo,
    sleep: async () => { assert.ok(retryMerges.length, "it restarts once its flake retry changes"); await retryMerges.shift()(); } }), RESTART);
  assert.equal(looks, 1, "its flake retry changed: it restarted");

  looks = 0;
  const configured = [() => writeFile(join(home, ".storytree", "agent-pool.json"), JSON.stringify({ checkout: "~/code/storytree03", watcher: { fixesPerRed: 3 } }))];
  assert.equal(await main(["watch"], { ...unpinned, home, codeRepo: repo,
    sleep: async () => { assert.ok(configured.length, "it restarts once its configuration changes"); await configured.shift()(); } }), RESTART);
  assert.equal(looks, 1, "its configuration changed: it restarted");
});

test("4.10 · every module watch.mjs imports, directly or through another, its own or one another workspace package loads as it starts, is named in WATCH_CODE", async () => {
  const src = dirname(fileURLToPath(import.meta.url));
  const reached = new Set([join(src, "watch.mjs")]);
  for (const file of reached) {
    const text = await readFile(file, "utf8");
    for (const [, path] of text.matchAll(/(?:\bfrom\s*|\bimport\s*\(\s*|^import\s+)["'](\.{1,2}\/[^"']+)["']/gm)) reached.add(join(dirname(file), path));
    for (const [, name] of text.matchAll(/^(?:(?:import|export)\b(?!\s+type\b)[^"';]*?\bfrom\s*|import\s+)["']([^."'][^"']*)["']/gm)) {
      const at = import.meta.resolve(name);
      if (at.startsWith("file:") && !at.includes("/node_modules/")) reached.add(fileURLToPath(at));
    }
  }
  const paths = [...reached].map((file) => relative(FACTORY, file).replaceAll("\\", "/"));
  assert.ok([`${RUNNER}/queue.mjs`, `${RUNNER}/command.mjs`, "../packages/claude-code-mod/src/index.mjs", "../packages/file-replacement/src/rename-into-place.ts", "../packages/base-dev-loop/src/import-graph.mjs"].every((path) => paths.includes(path)), `the walk followed watch.mjs's imports and theirs: ${paths}`);
  const unlisted = paths.filter((path) => !watching.WATCH_CODE.includes(path)).sort();
  assert.deepEqual(unlisted, [], `WATCH_CODE leaves out ${unlisted.join(", ")}`);
});

test("4.42 · the look loop reads main's changes to the secret-check exemptions list once an hour, not on every look", async (t) => {
  const b = await box(t);
  let version = "tree-a", laps = 0;
  const read = [], told = [];
  const watching = { ...b.options, loopPidFile: join(b.dir, "watch-loop.pid"), pid: 7, argsOf: async () => "",
    codeVersion: async () => version,
    readExemptions: async () => { read.push(b.options.now()); return [{ sha: "a1", at: "2026-10-27T00:00:00Z", pr: "7", by: "someone", added: ["x.test.ts"], removed: [] }]; },
    exemptionRecorded: async (about) => told.some((fyi) => fyi.about === about),
    recordExemption: async (fyi) => { told.push(fyi); },
    sleep: async () => { b.tick(20 * 60_000); if (++laps === 6) version = "tree-b"; } };
  assert.equal(await main(["watch"], watching), RESTART);
  assert.deepEqual(read.map((when) => (when - at) / 60_000), [0, 60], "read at its first look and an hour later");
  assert.equal(told.length, 1, "the change is told once");
});

test("12.1 · the look loop reads the pinned Node.js every six hours, not on every look, and a failed read is logged and the loop goes on", async (t) => {
  const b = await box(t);
  let version = "tree-a", laps = 0;
  const read = [];
  const watching = { ...b.options, loopPidFile: join(b.dir, "watch-loop.pid"), pid: 7, argsOf: async () => "",
    codeVersion: async () => version,
    node: { readPin: async () => { read.push(b.options.now()); if (read.length === 2) throw new Error("no network"); return undefined; } },
    sleep: async () => { b.tick(2 * 60 * 60_000); if (++laps === 7) version = "tree-b"; } };
  assert.equal(await main(["watch"], watching), RESTART);
  assert.deepEqual(read.map((when) => (when - at) / 3_600_000), [0, 6, 12], "read at its first look, then six hours apart");
  assert.ok(b.lines.some((line) => line.endsWith("node look failed: no network")), "the failed read is logged");
});

test("4.45 · on MERGED the watcher lets go of a pull request's claims as a merge, keep-open or not, so its increment's pending plan changes are applied first; a pull request closed unmerged is let go as no merge", async (t) => {
  const b = await box(t);
  await handOff(b, 41, "increment_one");
  await hand({ ...b.options, pr: 42, increment: "increment_two", session: SESSION, keepOpen: true, startWatcher: async () => {} });
  await handOff(b, 43, "increment_three");
  b.calls.length = 0;
  b.looks[41] = { state: "merged", head: "h1" };
  b.looks[42] = { state: "merged", head: "h1" };
  b.looks[43] = { state: "closed", head: "h1" };
  await watchOnce(b.options);
  assert.deepEqual(b.calls.filter(([, verb]) => verb === "let-go"), [
    ["workspace", "let-go", "41", "--reason", "PR #41 merged; released by the watcher", "--merged"],
    ["workspace", "let-go", "42", "--reason", "PR #42 merged; released by the watcher", "--merged"],
    ["workspace", "let-go", "43", "--reason", "PR #43 closed without merging; released by the watcher"],
  ]);
});

test("4.52 · the merge queue's removals for failed checks are read from the timeline with the queue's commit and its parents; a removal on merging, or one naming no commit, is not one", () => {
  const removal = (createdAt, reason, oid, parents) => ({ createdAt, reason, beforeCommit: oid ? { oid, parents: { nodes: parents.map((one) => ({ oid: one })) } } : null });
  const removed = [
    removal(minutes(-50), "failed_checks", "q1", ["main1", "h1"]),
    removal(minutes(-40), "FAILED_CHECKS", "q2", ["q0", "h2"]),
    removal(minutes(-30), "failed_checks", null, []),
    removal(minutes(-20), "merged", "q3", ["main2", "h2"]),
  ];
  assert.deepEqual(queueRemovals(pull({ removed })), [
    { at: minutes(-50), commit: "q1", parents: ["main1", "h1"] },
    { at: minutes(-40), commit: "q2", parents: ["q0", "h2"] },
  ]);
  assert.deepEqual(queueRemovals(pull({ removed }), new Set([minutes(-50)])), [{ at: minutes(-40), commit: "q2", parents: ["q0", "h2"] }], "one already seen is left out");
});

test("4.52 · a kept queue red is caused by the entry ahead when the queue commit's first parent never reached main; else, merged, a flake at the head it was red at and real after a new head; unknown when it never merged or that is unread", () => {
  const red = { at: minutes(-50), commit: "q1", parents: ["ahead1", "h1"] };
  assert.equal(queueOutcome(red, { merged: true, head: "h1", reached: false }), "ahead");
  assert.equal(queueOutcome(red, { merged: false, head: "h1", reached: false }), "ahead");
  assert.equal(queueOutcome(red, { merged: true, head: "h1", reached: true }), "flake");
  assert.equal(queueOutcome(red, { merged: true, head: "h2", reached: true }), "real");
  assert.equal(queueOutcome(red, { merged: false, head: "h1", reached: true }), "unknown");
  assert.equal(queueOutcome(red, { merged: true, head: "h1", reached: undefined }), "unknown");
});

test("4.52 · each merge-queue red the watcher sees is kept on its hand-off once, and when the watch ends each is written as a queue-red line with its outcome", async (t) => {
  const b = await box(t);
  await handOff(b, 41, "increment_one");
  await handOff(b, 42, "increment_two");
  const seen = { at: minutes(-50), commit: "q1", parents: ["main1", "h1"], checks: ["verify on Windows"], tests: ["4.2 · a red check"] };
  const later = { at: minutes(-30), commit: "q2", parents: ["ahead1", "h2"], checks: [], tests: [] };
  b.calls.length = 0;
  b.looks[41] = { state: "pending", head: "h1", queueReds: [seen] };
  b.looks[42] = { state: "pending", head: "h1", queueReds: [later] };
  await watchOnce(b.options);
  b.looks[41] = { state: "pending", head: "h2", queueReds: [seen, later] };
  await watchOnce(b.options);
  assert.deepEqual((await saved(b, 41)).queueReds.map((one) => one.commit), ["q1", "q2"], "kept once each, as it is seen");
  assert.deepEqual(b.calls, [], "nothing is written while the watch goes on");

  b.options.reached = async (sha) => sha === "main1";
  b.looks[41] = { state: "merged", head: "h2" };
  b.looks[42] = { state: "closed", head: "h2" };
  await watchOnce(b.options);
  assert.deepEqual(b.calls.filter(([, verb]) => verb === "queue-red"), [
    ["workspace", "queue-red", "41", "--increment", "increment_one", "--removed-at", minutes(-50), "--commit", "q1", "--check", "verify on Windows", "--test", "4.2 · a red check", "--outcome", "real"],
    ["workspace", "queue-red", "41", "--increment", "increment_one", "--removed-at", minutes(-30), "--commit", "q2", "--outcome", "ahead"],
    ["workspace", "queue-red", "42", "--increment", "increment_two", "--removed-at", minutes(-30), "--commit", "q2", "--outcome", "ahead"],
  ]);
  assert.deepEqual(await readdir(b.dir), [], "then forgotten");

  await handOff(b, 44, "increment_four");
  b.looks[44] = { state: "pending", head: "h1", queueReds: [later] };
  await watchOnce(b.options);
  b.calls.length = 0;
  b.options.reached = async () => { throw new Error("gh: HTTP 502"); };
  b.looks[44] = { state: "merged", head: "h2" };
  await watchOnce(b.options);
  assert.deepEqual(b.calls.filter(([, verb]) => verb === "queue-red"), [
    ["workspace", "queue-red", "44", "--increment", "increment_four", "--removed-at", minutes(-30), "--commit", "q2", "--outcome", "unknown"],
  ]);

  await handOff(b, 45, "increment_five");
  b.looks[45] = { state: "pending", head: "h1", queueReds: [later] };
  await watchOnce(b.options);
  b.calls.length = 0;
  delete b.options.reached;
  b.looks[45] = { state: "merged", head: "h2" };
  await watchOnce(b.options);
  assert.deepEqual(b.calls.filter(([, verb]) => verb === "queue-red"), [
    ["workspace", "queue-red", "45", "--increment", "increment_five", "--removed-at", minutes(-30), "--commit", "q2", "--outcome", "unknown"],
  ]);

  await handOff(b, 43, "increment_three");
  b.looks[43] = { state: "pending", head: "h1", queueReds: [seen] };
  await watchOnce(b.options);
  b.calls.length = 0;
  b.options.cutover = async () => minutes(60);
  await watchOnce(b.options);
  assert.deepEqual(b.calls.filter(([, verb]) => verb === "queue-red"), [
    ["workspace", "queue-red", "43", "--increment", "increment_three", "--removed-at", minutes(-50), "--commit", "q1", "--check", "verify on Windows", "--test", "4.2 · a red check", "--outcome", "unknown"],
  ]);
});

test("4.52 · a queue commit's red check runs are named with their Actions runs, and GitHub's compare of main with a commit says whether it is on main", () => {
  assert.deepEqual(failedOnQueue([
    { name: "verify", conclusion: "failure", details_url: "https://github.com/o/r/actions/runs/41/job/1" },
    { name: "verify on macOS", conclusion: "cancelled", details_url: "https://github.com/o/r/actions/runs/41/job/2" },
    { name: "verify on Linux", conclusion: "success", details_url: "https://github.com/o/r/actions/runs/41/job/3" },
    { name: "CodeQL", conclusion: "failure", details_url: "https://github.com/o/r/runs/7" },
  ]), { checks: ["verify", "verify on macOS", "CodeQL"], runs: [41] });
  assert.equal(onMain("behind"), true);
  assert.equal(onMain("identical"), true);
  assert.equal(onMain("diverged"), false);
  assert.equal(onMain("ahead"), false);
  assert.throws(() => onMain(""), /read nothing/);
});

test("4.47 · on MERGED a pull request handed over to keep its increment open clears its event wait marked with that pull request, so the increment's wait for the owner is listed for reading again; a merge that closes the increment marks nothing", async (t) => {
  const b = await box(t);
  await hand({ ...b.options, pr: 41, increment: "increment_one", session: SESSION, keepOpen: true, startWatcher: async () => {} });
  await handOff(b, 42, "increment_two");
  b.calls.length = 0;
  b.looks[41] = { state: "merged", head: "h1" };
  b.looks[42] = { state: "merged", head: "h1" };
  await watchOnce(b.options);
  assert.deepEqual(b.calls.filter(([, , verb]) => verb === "unwait"), [
    ["arc", "increment", "unwait", "increment_one", "--for", "event", "--merged", "41"],
    ["arc", "increment", "unwait", "increment_two", "--for", "event", "--reason", "PR #42 merged"],
  ]);
});

test("4.11 · a pull request handed over to keep its increment open is watched and fixed, and on MERGED leaves the increment open", async (t) => {
  const b = await box(t);
  await hand({ ...b.options, pr: 41, increment: "increment_one", session: SESSION, keepOpen: true, startWatcher: async () => {} });
  assert.doesNotMatch(b.calls[0][7], /closes this/, "its wait does not promise to close the increment");
  b.looks[41] = red;
  await watchOnce(b.options);
  assert.match(b.fixes[0].brief, /watch\.mjs hand 41 increment_one --keep-open/, "the fix session hands it back keeping it open");
  b.live.clear();
  b.calls.length = 0;
  b.looks[41] = { state: "merged", head: "h2" };
  await watchOnce(b.options);
  assert.deepEqual(b.calls, [
    ["arc", "increment", "unwait", "increment_one", "--for", "event", "--merged", "41"],
    ["workspace", "let-go", "41", "--reason", "PR #41 merged; released by the watcher", "--merged"],
  ], "no close");
  assert.match(b.lines.at(-1), /PR #41 merged: increment_one stays open/);
  assert.deepEqual(await readdir(b.dir), []);

  const handed = [];
  await handOver({ pr: 43, increment: "increment_one", session: SESSION, keepOpen: true, onBox: false, local: async () => {},
    remote: async (args) => { handed.push(args); return ""; } });
  assert.deepEqual(handed, [["hand", "43", "increment_one", "--session", SESSION, "--keep-open"]], "the flag travels over ssh");
  const outs = [];
  await main(["hand", "44", "increment_one", "--keep-open", "--session", SESSION], { ...b.options, dir: b.dir, out: (line) => outs.push(line),
    pidFile: join(b.dir, "watch.pid"), argsOf: async () => "", startWatcher: async () => 1 });
  const record = await saved(b, 44);
  assert.equal(record.keepOpen, true); assert.equal(record.session, SESSION);
  assert.match(outs[0], /stays open/);
});

test("4.11 · a pull request handed over again through the library to keep its increment open, after the watcher took it, lands without closing it", async (t) => {
  const b = await box(t);
  await hand({ ...b.options, pr: 41, increment: "increment_one", session: "bbbb-session", startWatcher: async () => {} });
  b.looks[41] = red;
  await watchOnce(b.options);
  const written = [];
  const library = async (args) => { written.push(args); return ""; };
  const lines = await handThroughLibrary({ pr: 41, increment: "increment_one", session: SESSION, branch: "claude/pr-41", keepOpen: true, storytree: library, now: () => at });
  assert.match(lines[0], /stays open for its next pull request/);
  b.options.storytree = async (args) => { b.calls.push(args); return args[1] === "waits" ? `  - event  ${written[0][7]} — increment_one  The one, on arc_a  An arc; check back 2026-10-13\n` : ""; };
  await adoptRequests(b.options);
  const record = await saved(b);
  assert.equal(record.keepOpen, true, "the record holds what the reply said");
  assert.equal(record.session, SESSION, "the claims released on merge are the latest handing session's");
  assert.equal(record.fixes.length, 1, "its fix sessions are kept");

  b.live.clear();
  b.calls.length = 0;
  b.looks[41] = { state: "merged", head: "h2" };
  await watchOnce(b.options);
  assert.ok(!b.calls.some(([, , verb]) => verb === "close"), "kept open, as the repeated hand-over asked");
  assert.match(b.lines.at(-1), /PR #41 merged: increment_one stays open/);
});

test("4.14 · a fix session refused by another session's claim hands back without counting, and is retried once the holder's session ends", async (t) => {
  const b = await box(t);
  await handOff(b, 41, "increment_one");
  await handOff(b, 42, "increment_two");
  b.looks[41] = red;
  b.looks[42] = red;
  await watchOnce(b.options);
  assert.equal(b.fixes.length, 2);
  assert.match(b.fixes[1].brief, /watch\.mjs hand 42 increment_two --refused/, "the brief says how to hand back a refusal");
  await hand({ ...b.options, pr: 42, increment: "increment_two", session: SESSION, refused: true, startWatcher: async () => {} });
  b.live.delete(1002);
  for (let round = 0; round < 3; round++) await watchOnce(b.options);
  assert.equal(b.fixes.length, 2, "no retry while the holder's fix session runs");
  b.live.clear();
  await watchOnce(b.options);
  assert.deepEqual(b.fixes.map((fix) => fix.pr), [41, 42, 41], "#41's next session starts; #42 waits while it runs");
  b.live.clear();
  b.tick(15 * 60_000);
  await watchOnce(b.options);
  assert.deepEqual(b.fixes.map((fix) => fix.pr), [41, 42, 41, 42], "retried once no other fix session runs and the back-off has passed");
  assert.match(b.fixes[3].brief, /Fix session 1 of 2/, "the refusal is not counted");
  b.live.clear();
  await watchOnce(b.options);
  assert.deepEqual(b.reviews.map((review) => review.pr), [41, 41], "#41 used its two, so it is reviewed, and reviewed again when its review recorded no verdict");
  assert.ok(!b.calls.some(([, , verb, inc, , waitFor]) => verb === "wait" && inc === "increment_two" && waitFor === "owner"),
    "#42's refusal leaves it one more");
  assert.equal(b.fixes.filter((fix) => fix.pr === 42).length, 3);
});

test("4.14 · a refused fix session is not started again while the session its refusal names still holds a claim, and is once that claim clears", async (t) => {
  const holding = `  - capability capability_shared  Claude Code bbbb-other (live, on claude/y), since 2026-10-10T11:00:00Z: other`;
  const b = await box(t, { board: `1 claim now:\n${holding}` });
  await handOff(b, 42, "increment_two");
  b.looks[42] = red;
  await watchOnce(b.options);
  assert.match(b.fixes[0].brief, /--refused --holder <session>/, "the brief says how to name the holder");
  await main(["hand", "42", "increment_two", "--refused", "--holder", "bbbb-other"], { dir: b.dir, now: b.options.now, out: () => {},
    storytree: b.options.storytree, viewOf: b.options.viewOf, pidFile: join(b.dir, "pid"), argsOf: async () => "", startWatcher: async () => 1 });
  assert.equal((await saved(b, 42)).fixes.at(-1).holder, "bbbb-other");
  b.live.clear();
  for (let round = 0; round < 3; round++) { b.tick(60 * 60_000); await watchOnce(b.options); }
  assert.equal(b.fixes.length, 1, "no other fix session runs, but the holder still holds its claim");
  b.options.storytree = async (args) => { b.calls.push(args); return args[0] === "noticeboard" ? "No claims now." : ""; };
  await watchOnce(b.options);
  assert.equal(b.fixes.length, 2, "retried once the holder's claim clears");
  assert.match(b.fixes[1].brief, /Fix session 1 of 2/, "the refusal is not counted");
});

const watcherHolds = (pr) => `  - increment increment_${pr}  watcher pull-request-${pr} (live, on claude/pr-${pr}), since 2026-10-10T11:00:00Z: handed over by ${SESSION} at its end`;

async function refusedBy(t, holder) {
  const b = await box(t, { board: `2 claims now:\n${watcherHolds(41)}\n${watcherHolds(42)}` });
  await handOff(b, 42, "increment_42");
  b.looks[42] = red;
  await watchOnce(b.options);
  await main(["hand", "42", "increment_42", "--refused", "--holder", holder], { dir: b.dir, now: b.options.now, out: () => {},
    storytree: b.options.storytree, viewOf: b.options.viewOf, pidFile: join(b.dir, "pid"), argsOf: async () => "", startWatcher: async () => 1 });
  b.live.clear();
  return b;
}

test("16.6 · a fix session refused by its own pull request's hold is retried after the back-off, though that hold stays on the board", async (t) => {
  const b = await refusedBy(t, "pull-request-42");
  b.tick(5 * 60_000);
  await watchOnce(b.options);
  assert.equal(b.fixes.length, 1, "not retried before the back-off has passed");
  b.tick(10 * 60_000);
  await watchOnce(b.options);
  assert.equal(b.fixes.length, 2, "retried once the 15 minute back-off has passed, while pull-request-42's hold is still on the board");
  assert.match(b.fixes[1].brief, /Fix session 1 of 2/, "the refusal is not counted");
});

test("16.6 · a fix session refused by another pull request's hold waits on it, however long after the refusal", async (t) => {
  const b = await refusedBy(t, "pull-request-41");
  for (let round = 0; round < 3; round++) { b.tick(60 * 60_000); await watchOnce(b.options); }
  assert.equal(b.fixes.length, 1, "pull-request-41 still holds its claim, so nothing starts");
  b.options.storytree = async (args) => { b.calls.push(args); return args[0] === "noticeboard" ? `1 claim now:\n${watcherHolds(42)}` : ""; };
  await watchOnce(b.options);
  assert.equal(b.fixes.length, 2, "retried once pull-request-41 holds no claim");
});

const claimed = (capability, who, reason = "other") => `  - capability ${capability}  ${who} (live, on claude/y), since 2026-10-10T11:00:00Z: ${reason}`;
const ownHold = claimed("capability_shared", "watcher pull-request-42", `handed over by ${SESSION} at its end`);
const taken = claimed("capability_shared", "Claude Code cccc-other");

async function refusedCapability(t, holder) {
  const b = await box(t);
  let board = "No claims now.";
  b.options.storytree = async (args) => { b.calls.push(args); return args[0] === "noticeboard" ? board : ""; };
  await handOff(b, 42, "increment_42");
  b.looks[42] = red;
  await watchOnce(b.options);
  const said = [];
  const code = await main(["hand", "42", "increment_42", "--session", SESSION, "--refused", "--capability", "capability_shared", ...(holder ? ["--holder", holder] : [])], {
    env: {}, home: b.dir, platform: "linux", dir: b.dir, now: b.options.now, out: (line) => said.push(line), storytree: b.options.storytree, viewOf: b.options.viewOf,
    pidFile: join(b.dir, "pid"), argsOf: async () => "", startWatcher: async () => 1 });
  assert.equal(code, 0, said.join("\n"));
  b.live.clear();
  const lookWith = async (...claims) => { board = `${claims.length} claims now:\n${claims.join("\n")}`; await watchOnce(b.options); };
  return { b, lookWith };
}

test("16.6 · a fix session refused a capability is not followed by another while a session that took it over holds it, and is once only its own hold has it", async (t) => {
  const { b, lookWith } = await refusedCapability(t, "bbbb-other");
  await lookWith(claimed("capability_other", "Claude Code bbbb-other"), ownHold);
  assert.equal(b.fixes.length, 1, "the named holder still holds a claim, though not the refused capability");
  for (let round = 0; round < 3; round++) { b.tick(60 * 60_000); await lookWith(taken, ownHold); }
  assert.equal(b.fixes.length, 1, "the named holder let go, but cccc-other holds the refused capability");
  await lookWith(ownHold);
  assert.equal(b.fixes.length, 2, "retried once only pull-request-42's own hold has the capability");
  assert.match(b.fixes[1].brief, /Fix session 1 of 2/, "the refusal is not counted");
});

test("16.6 · a fix session refused by its own pull request's hold still waits after the back-off while any other holder has the refused capability", async (t) => {
  const { b, lookWith } = await refusedCapability(t, "pull-request-42");
  b.tick(60 * 60_000);
  await lookWith(ownHold, taken);
  assert.equal(b.fixes.length, 1, "another session holds the capability");
  await lookWith(ownHold, claimed("capability_shared", "watcher pull-request-420"));
  assert.equal(b.fixes.length, 1, "pull request 420's hold is not this pull request's own");
  await lookWith(ownHold, claimed("capability_shared", "Claude Code dddd-other", "after watcher pull-request-42 (live, on claude/y) lets go"));
  assert.equal(b.fixes.length, 1, "a claim's reason naming this pull request's hold does not make it that hold");
  await lookWith(ownHold);
  assert.equal(b.fixes.length, 2, "its own hold on the refused capability stops nothing");
  assert.match(b.fixes[1].brief, /Fix session 1 of 2/, "the refusal is not counted");
});

test("16.6 · a fix session refused a capability with no holder named waits while any session holds it, and for the back-off", async (t) => {
  const { b, lookWith } = await refusedCapability(t);
  b.tick(5 * 60_000);
  await lookWith();
  assert.equal(b.fixes.length, 1, "nobody holds the capability, but the back-off has not passed");
  for (let round = 0; round < 3; round++) { b.tick(60 * 60_000); await lookWith(taken); }
  assert.equal(b.fixes.length, 1, "the back-off has passed, but a session holds the refused capability");
  await lookWith();
  assert.equal(b.fixes.length, 2, "retried once no session holds it");
  assert.match(b.fixes[1].brief, /Fix session 1 of 2/, "the refusal is not counted");
});

test("16.6 · only a claim of the refused capability holds the retry, not another capability's claim whose reason names it or whose id begins with it", async (t) => {
  const { b, lookWith } = await refusedCapability(t, "bbbb-other");
  await lookWith(taken);
  assert.equal(b.fixes.length, 1, "a claim of the refused capability itself holds it");
  await lookWith(
    claimed("capability_unrelated", "Claude Code cccc-other", "needed before capability_shared lands, see - capability capability_shared "),
    claimed("capability_shared_wide", "Claude Code dddd-other"),
  );
  assert.equal(b.fixes.length, 2, "neither claim is of capability_shared, so one fix starts");
  assert.match(b.fixes[1].brief, /Fix session 1 of 2/, "the refusal is not counted");
});

test("16.4 · a refused fix session records its contested capability beside its holder and refusal time, and its brief names both options", async (t) => {
  const b = await box(t);
  await handOff(b, 42, "increment_two");
  b.looks[42] = red;
  await watchOnce(b.options);
  await main(["hand", "42", "increment_two", "--refused", "--capability", "capability_shared", "--holder", "bbbb-other"], { dir: b.dir, now: b.options.now, out: () => {},
    storytree: b.options.storytree, viewOf: b.options.viewOf, pidFile: join(b.dir, "pid"), argsOf: async () => "", startWatcher: async () => 1 });
  const fix = (await saved(b, 42)).fixes.at(-1);
  assert.deepEqual({ refused: fix.refused, refusedAt: fix.refusedAt, capability: fix.capability, holder: fix.holder },
    { refused: true, refusedAt: minutes(0), capability: "capability_shared", holder: "bbbb-other" });
  assert.match(b.fixes[0].brief, /watch\.mjs hand 42 increment_two --refused --capability <capability> --holder <session>/);
});

test("16.4 · a refused hand-back on a hand-off with no fixes leaves its fixes empty", async (t) => {
  const b = await box(t);
  await handOff(b, 42, "increment_two");
  await hand({ ...b.options, pr: 42, increment: "increment_two", session: SESSION, branch: "claude/pr-42", refused: true,
    capability: "capability_shared", holder: "bbbb-other", startWatcher: async () => {} });
  assert.deepEqual((await saved(b, 42)).fixes, []);
});

test("4.14 · a refusal that names no holder is retried only after a back-off, not at the next look", async (t) => {
  const b = await box(t);
  await handOff(b, 42, "increment_two");
  b.looks[42] = red;
  await watchOnce(b.options);
  await hand({ ...b.options, pr: 42, increment: "increment_two", session: SESSION, refused: true, startWatcher: async () => {} });
  b.live.clear();
  for (let round = 0; round < 5; round++) { b.tick(60_000); await watchOnce(b.options); }
  assert.equal(b.fixes.length, 1, "five looks a minute apart start nothing");
  b.tick(15 * 60_000);
  await watchOnce(b.options);
  assert.equal(b.fixes.length, 2, "retried once the back-off has passed");
});

test("4.15 · pull requests that conflict with main are merged one at a time, lowest first, and none waits on the owner for it", async (t) => {
  const b = await box(t);
  const conflict = readPull(pull({ checks: [passed], mergeable: "CONFLICTING" }), { since: minutes(-60), now: at, graceMs: 0 });
  for (const pr of [43, 41, 42]) { await handOff(b, pr, `increment_${pr}`); b.looks[pr] = conflict; }
  await watchOnce(b.options);
  assert.deepEqual(b.fixes.map((fix) => fix.pr), [41], "one merge session at a time");
  await watchOnce(b.options);
  assert.deepEqual(b.fixes.map((fix) => fix.pr), [41]);
  b.live.clear();
  b.looks[41] = { state: "merged", head: "h2" };
  await watchOnce(b.options);
  assert.deepEqual(b.fixes.map((fix) => fix.pr), [41, 42], "the next sibling once the first is done");
  b.looks[42] = { state: "pending", head: "h2" };
  b.live.clear();
  await watchOnce(b.options);
  assert.deepEqual(b.fixes.map((fix) => fix.pr), [41, 42, 43]);
  b.looks[44] = red;
  await handOff(b, 44, "increment_44");
  await watchOnce(b.options);
  assert.deepEqual(b.fixes.map((fix) => fix.pr), [41, 42, 43, 44], "a red that is no conflict does not wait for the merge");
  assert.ok(!b.calls.some(([, , verb, , , waitFor]) => verb === "wait" && waitFor === "owner"));
});

test("4.13 · a pull request handed over after its increment closed landed on an earlier one is watched, fixed and released, with no wait or close", async (t) => {
  const b = await box(t);
  b.options.disposition = async () => "landed";
  const storytree = b.options.storytree;
  b.options.storytree = async (args) => {
    if (args[2] === "wait" || args[2] === "unwait" || args[2] === "close") throw new Error(`increment "increment_one" is closed, and waits for nothing`);
    return storytree(args);
  };
  await hand({ ...b.options, pr: 42, increment: "increment_one", session: SESSION, startWatcher: async () => {} });
  assert.equal((await saved(b, 42)).closed, true, "the hand-off stands, marked as on a closed increment");
  b.looks[42] = { ...red, head: "h1" };
  await watchOnce(b.options);
  assert.equal(b.fixes.length, 1, "its red gets a fix session");
  assert.match(b.fixes[0].brief, /already closed/, "told not to claim the closed increment");
  assert.match(b.fixes[0].brief, /watch\.mjs hand 42 increment_one/);
  b.live.clear();
  b.calls.length = 0;
  b.looks[42] = { state: "merged", head: "h2" };
  await watchOnce(b.options);
  assert.deepEqual(b.calls, [
    ["workspace", "let-go", "42", "--reason", "PR #42 merged; released by the watcher", "--merged"],
  ], "no wait cleared and no close tried");
  assert.match(b.lines.at(-1), /PR #42 merged: increment_one had already closed/);
  assert.ok(!b.lines.some((line) => line.includes("refused")), "nothing refused along the way");
  assert.deepEqual(await readdir(b.dir), []);

  await assert.rejects(hand({ ...b.options, storytree: async () => { throw new Error("increment_nope is not a live increment"); },
    pr: 43, increment: "increment_nope", session: SESSION, startWatcher: async () => {} }), /not a live increment/, "any other refusal still stops the hand-off");
});

const conflictOn = (head, checks = [passed]) => readPull(pull({ head, checks, mergeable: "CONFLICTING" }), { since: minutes(-60), now: at, graceMs: 0 });

test("4.18 · a pull request that conflicts with main reads as a conflict even when a check failed too, so its merges run one at a time", async (t) => {
  const both = conflictOn("h1", [passed, failed]);
  assert.equal(both.state, "red");
  assert.equal(both.conflict, true, "the conflict is not hidden by the failed check");
  assert.match(both.why, /conflicts with main/);
  assert.match(both.why, /verify on Windows failed/);

  const b = await box(t);
  for (const pr of [41, 42]) { await handOff(b, pr, `increment_${pr}`); b.looks[pr] = both; }
  await watchOnce(b.options);
  assert.deepEqual(b.fixes.map((fix) => fix.pr), [41], "the second conflict waits for the first merge session");
});

test("4.19 · a fix session that pushed is not counted when a newer main conflicts its branch again, and a cap on all sessions stops a loop", async (t) => {
  const b = await box(t);
  await handOff(b);
  let head = 0;
  for (let round = 0; round < 4; round++) { b.looks[41] = conflictOn(`h${++head}`); await watchOnce(b.options); b.live.clear(); }
  assert.equal(b.fixes.length, 4, "every fix that moved the branch is free");
  assert.match(b.fixes[3].brief, /Fix session 1 of 3/);
  b.looks[41] = conflictOn(`h${head}`);
  await watchOnce(b.options);
  assert.equal(b.fixes.length, 5, "a fix that did not push counts");
  assert.match(b.fixes[4].brief, /Fix session 2 of 3/);

  const capped = await box(t);
  capped.options.cap = 3;
  await handOff(capped);
  for (let round = 0; round < 5; round++) { capped.looks[41] = conflictOn(`h${round}`); await watchOnce(capped.options); capped.live.clear(); }
  assert.equal(capped.fixes.length, 3, "no fourth session past the cap");
  assert.deepEqual(await readdir(capped.dir), [], "the hand-off is dropped");

  const plain = await box(t);
  await handOff(plain);
  for (let round = 0; round < 3; round++) { plain.looks[41] = { ...red, head: `h${round}` }; await watchOnce(plain.options); plain.live.clear(); }
  assert.equal(plain.fixes.length, 2, "a red that is no conflict counts every fix");
});

test("4.20 · a conflict past the limit goes back on its arc as ready work, naming its pull request and branch, never to the owner", async (t) => {
  const b = await box(t);
  b.options.storytree = async (args) => {
    b.calls.push(args);
    if (args[0] === "library" && args[1] === "read") return "The increment's own breakdown.";
    if (args[2] === "edit") b.calls.at(-1).push(await readFile(args.at(-1).slice(1), "utf8"));
    return "";
  };
  await handOff(b);
  b.looks[41] = { ...conflictOn("h1"), branch: "claude/increment-one" };
  for (let round = 0; round < 4; round++) { await watchOnce(b.options); b.live.clear(); }
  assert.equal(b.fixes.length, 3, "the limit and the conflict's one more");
  assert.ok(!b.calls.some(([, , verb, , , waitFor]) => verb === "wait" && waitFor === "owner"), "no owner wait");
  const edit = b.calls.find(([, , verb]) => verb === "edit");
  assert.deepEqual(edit.slice(0, 5), ["arc", "increment", "edit", "increment_one", "--body"]);
  const body = edit.at(-1);
  assert.match(body, /^The increment's own breakdown\./, "the body keeps what it said");
  assert.match(body, /PR #41/); assert.match(body, /claude\/increment-one/); assert.match(body, /merge origin\/main/);
  assert.deepEqual(b.calls.slice(-2), [["arc", "increment", "unwait", "increment_one", "--for", "event", "--reason", "PR #41 went back on its arc: it still conflicts with main after 3 fix sessions"],
    ["workspace", "let-go", "41", "--reason", "PR #41 still conflicts with main after 3 fix sessions; released by the watcher"]], "the pool may take it again");
  assert.deepEqual(await readdir(b.dir), [], "the hand-off is dropped");
  assert.match(b.lines.at(-1), /PR #41.*back on its arc/);
});

const closedIncrement = (b) => {
  const storytree = b.options.storytree;
  b.options.storytree = async (args) => {
    if (args[2] === "wait" || args[2] === "unwait" || args[2] === "close") throw new Error(`increment "increment_one" is closed, and waits for nothing`);
    return storytree(args);
  };
};

test("4.68 · a hand-over whose increment closed withdrawn saves no record, holds the pull request off the merge queue, lets its claims go and starts no watcher", async (t) => {
  const b = await box(t);
  await handOff(b, 42);
  assert.equal((await saved(b, 42)).pr, 42, "an earlier hand-off of the pull request");
  closedIncrement(b);
  const asked = [], withheld = [];
  b.options.disposition = async (increment, project) => { asked.push([increment, project]); return "withdrawn"; };
  b.options.withhold = async (pr, repo) => { withheld.push([pr, repo]); };
  b.calls.length = 0;
  let started = 0;
  const result = await hand({ ...b.options, pr: 42, increment: "increment_one", session: SESSION, branch: "claude/pr-42", refused: true, startWatcher: async () => { started++; } });
  assert.deepEqual(asked, [["increment_one", undefined]], "the closed increment's outcome is read once");
  assert.deepEqual(withheld, [[42, HOME]], "the pull request is held and dequeued");
  assert.equal(result.closed, true);
  assert.equal(result.withdrawn, true);
  assert.match(result.held, /owner/, "it says the pull request is left to the owner");
  assert.deepEqual(await readdir(b.dir), [], "no record, the earlier one gone");
  assert.equal(started, 0, "no watcher started for it");
  assert.equal(b.calls.filter((args) => args[0] === "workspace").length, 1, "one workspace call");
  assert.deepEqual(b.calls.find((args) => args[0] === "workspace").slice(0, 3), ["workspace", "let-go", "42"], "its claims let go, none held");
});

test("4.68 · a watched hand-off whose increment closes withdrawn is dropped at the next look, whatever its pull request reads, with no fix, review or enqueue", async (t) => {
  for (const look of [red, { state: "pending", head: "h1" }, { state: "pending", head: "h1", stranded: "PR_41" }]) {
    const b = await box(t);
    await handOff(b);
    const withheld = [], enqueued = [], asked = [];
    b.options.disposition = async (increment, project) => { asked.push([increment, project]); return "withdrawn"; };
    b.options.withhold = async (pr, repo) => { withheld.push([pr, repo]); };
    b.options.enqueue = async (id, head) => { enqueued.push([id, head]); };
    b.looks[41] = look;
    b.calls.length = 0;
    await watchOnce(b.options);
    assert.deepEqual(asked, [["increment_one", undefined]], `${look.state}: asked once`);
    assert.deepEqual(withheld, [[41, HOME]], `${look.state}: held and dequeued`);
    assert.deepEqual(b.calls.map((args) => args.slice(0, 3)), [["workspace", "let-go", "41"]], `${look.state}: claims let go, nothing else`);
    assert.deepEqual([b.fixes.length, b.reviews.length, enqueued.length], [0, 0, 0], `${look.state}: no session, no enqueue`);
    assert.deepEqual(await readdir(b.dir), [], `${look.state}: forgotten`);
    assert.match(b.lines.at(-1), /PR #41.*increment_one.*withdrawn.*owner/, `${look.state}: said in the log`);
  }
});

test("4.68 · a watched hand-off whose increment is not withdrawn is watched as before, and a hold that failed keeps the record and starts nothing", async (t) => {
  const b = await box(t);
  await handOff(b);
  const asked = [], withheld = [];
  b.options.disposition = async (increment) => { asked.push(increment); return "landed"; };
  b.options.withhold = async (pr) => { withheld.push(pr); };
  b.looks[41] = red;
  await watchOnce(b.options);
  assert.deepEqual(asked, ["increment_one"]);
  assert.deepEqual(withheld, [], "a landed outcome is no withdrawal");
  assert.equal(b.fixes.length, 1, "its red gets a fix session");

  const w = await box(t);
  await handOff(w);
  w.options.disposition = async () => "withdrawn";
  w.options.withhold = async () => { throw new Error("gh: rate limited"); };
  w.options.enqueue = async () => { throw new Error("must not enqueue"); };
  w.looks[41] = red;
  w.calls.length = 0;
  await watchOnce(w.options);
  assert.equal((await saved(w)).pr, 41, "the record is kept for the next look");
  assert.equal(w.fixes.length, 0, "no fix session");
  assert.deepEqual(w.calls, [], "no claims let go while the pull request is not held");
  assert.ok(w.lines.some((line) => /PR #41/.test(line) && /rate limited/.test(line)), "said why");
});

test("4.68 · a hand-over of a withdrawn increment with no earlier record saves none and says the pull request is left to the owner", async (t) => {
  const b = await box(t);
  closedIncrement(b);
  b.options.disposition = async () => "withdrawn";
  b.options.withhold = async () => {};
  const result = await hand({ ...b.options, pr: 43, increment: "increment_one", session: SESSION, branch: "claude/pr-43", startWatcher: async () => {} });
  assert.equal(result.withdrawn, true);
  assert.deepEqual(await readdir(b.dir), []);
});

test("4.68 · the hand command for a withdrawn increment says its pull request is not watched, is held and is left to the owner, and never says it was handed to the watcher", async (t) => {
  const b = await box(t);
  closedIncrement(b);
  b.options.disposition = async () => "withdrawn";
  const withheld = [], lines = [];
  b.options.withhold = async (pr) => { withheld.push(pr); };
  let started = 0;
  const code = await main(["hand", "41", "increment_one", "--session", SESSION], { ...b.options, dir: b.dir, out: (line) => lines.push(line),
    pidFile: join(b.dir, "watch.pid"), argsOf: async () => "", startWatcher: async () => { started++; return 1; } });
  assert.equal(code, 0);
  assert.deepEqual(withheld, [41]);
  assert.equal(started, 0, "no watcher started");
  assert.equal(lines.length, 1, lines.join("\n"));
  assert.match(lines[0], /^PR #41 is not watched: increment_one closed withdrawn.*hold label.*left to the owner/);
  assert.doesNotMatch(lines.join("\n"), /handed to the watcher/);
  assert.deepEqual(await readdir(b.dir), [], "no record");
});

test("4.68 · the box's disposition reads a closed increment's outcome from the library and says nothing when it cannot", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "lane-watch-disposition-"));
  t.after(() => removeTemp(dir));
  const asked = [];
  let answer = { stdout: JSON.stringify({ disposition: "withdrawn", pr: null }) };
  const box2 = boxDefaults({ home: dir, env: { LANES_DIR: dir }, exec: async (command, args) => {
    asked.push([command, ...args]);
    if (answer instanceof Error) throw answer;
    return answer;
  } });
  assert.equal(await box2.disposition("increment_one"), "withdrawn");
  assert.deepEqual(asked[0].slice(-5), ["library", "read", "increment_one", "--field", "outcome"]);
  answer = { stdout: JSON.stringify({ disposition: "landed", pr: 41 }) };
  assert.equal(await box2.disposition("increment_one"), "landed");
  for (const unread of [new Error("no such increment"), { stdout: "not json" }, { stdout: "{}" }]) {
    answer = unread;
    assert.equal(await box2.disposition("increment_one"), undefined);
  }
});

test("4.68 · the box's withhold puts the hold label on the pull request, takes it out of the merge queue, and is satisfied by one that was not queued", { skip: process.platform !== "linux" && "platform:linux: the fake gh is a bash script" }, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "lane-watch-withhold-"));
  t.after(() => removeTemp(dir));
  const bin = join(dir, "bin");
  await mkdir(bin);
  await writeFile(join(bin, "gh"), `#!/usr/bin/env bash
echo "$*" >> "$(dirname "$0")/calls"
case "$1 $2" in
  "pr view") echo '{"id":"PR_node_7"}';;
  "api graphql")
    case "$(cat "$(dirname "$0")/mode")" in
      queued) echo '{}';;
      unqueued) echo "GraphQL: Pull request is not in the merge queue" >&2; exit 1;;
      *) echo "boom: rate limited" >&2; exit 1;;
    esac;;
esac
`);
  await chmod(join(bin, "gh"), 0o755);
  const path = process.env.PATH;
  t.after(() => { process.env.PATH = path; });
  process.env.PATH = [bin, path].join(delimiter);
  const mode = (name) => writeFile(join(bin, "mode"), name);
  const calls = async () => (await readFile(join(bin, "calls"), "utf8")).trim().split("\n");
  const box2 = boxDefaults({ home: dir, env: { LANES_DIR: dir } });

  await mode("queued");
  await box2.withhold(7);
  assert.deepEqual(await calls(), [
    "pr edit 7 -R storytree-ai/storytree --add-label hold",
    "pr view 7 -R storytree-ai/storytree --json id",
    "api graphql -f id=PR_node_7 -f query=mutation($id: ID!) { dequeuePullRequest(input: {id: $id}) { mergeQueueEntry { position } } }",
  ]);
  await writeFile(join(bin, "calls"), "");
  await mode("unqueued");
  await box2.withhold(8, "acme/site");
  assert.deepEqual((await calls()).slice(0, 2), ["pr edit 8 -R acme/site --add-label hold", "pr view 8 -R acme/site --json id"]);
  await mode("broken");
  await assert.rejects(box2.withhold(9), /boom: rate limited/, "any other refusal of the dequeue is not swallowed");
});

test("4.22 · a hand-over holds the session's claims for its pull request on its branch, and those for its increment on none, until it merges or closes, says when it could not, and a pull request closed unmerged lets them go", async (t) => {
  const b = await box(t);
  const outs = [];
  await main(["hand", "41", "increment_one", "--session", SESSION], { ...b.options, dir: b.dir, out: (line) => outs.push(line),
    pidFile: join(b.dir, "watch.pid"), argsOf: async () => "", startWatcher: async () => 1 });
  assert.deepEqual(b.calls.at(-1), ["workspace", "hold", "41", "--holder", SESSION, "--branch", "claude/pr-41", "--increment", "increment_one"], "held on the pull request's own branch, with the claims taken on no branch for its increment");

  const said = await hand({ ...b.options, pr: 42, increment: "increment_two", session: "", branch: "claude/pr-42", startWatcher: async () => {} });
  assert.match(said.held, /no session id/);
  const unread = await hand({ ...b.options, pr: 43, increment: "increment_three", session: SESSION, branch: "", startWatcher: async () => {} });
  assert.match(unread.held, /branch could not be read/);
  assert.ok(!b.calls.some(([family, verb, pr]) => family === "workspace" && verb === "hold" && pr !== "41"), "nothing to hold them by, none held");
  const failing = { ...b.options, storytree: async (args) => { if (args[1] === "hold") throw new Error("the library is out of reach"); return ""; } };
  const refused = await hand({ ...failing, pr: 44, increment: "increment_four", session: SESSION, branch: "claude/pr-44", startWatcher: async () => {} });
  assert.match(refused.held, /could not be held \(the library is out of reach\)/);
  assert.equal((await saved(b, 44)).pr, 44, "the hand-off stands, and the close-out releases the claims as before");

  b.calls.length = 0;
  b.looks[41] = { state: "closed", head: "h1" };
  for (const pr of [42, 43, 44]) b.looks[pr] = { state: "pending", head: "h1" };
  await watchOnce(b.options);
  assert.deepEqual(b.calls.filter(([, verb]) => verb === "let-go"), [["workspace", "let-go", "41", "--reason", "PR #41 closed without merging; released by the watcher"]]);
});

test("4.23 · a pull request open past three days since it was handed over gives its claims up and goes back on its arc as ready work; a red at its session cap lets them go too", async (t) => {
  const b = await box(t);
  await handOff(b);
  b.looks[41] = { state: "pending", head: "h1", branch: "claude/increment-one" };
  b.tick(3 * 86_400_000 - 60_000);
  await watchOnce(b.options);
  assert.ok(!b.calls.some(([, verb]) => verb === "let-go"), "within three days it holds them");
  b.tick(120_000);
  await watchOnce(b.options);
  assert.deepEqual(b.calls.slice(-3).map((call) => call.slice(0, 3)), [["arc", "increment", "edit"], ["arc", "increment", "unwait"], ["workspace", "let-go", "41"]]);
  assert.match(b.calls.at(-1)[4], /open for 3 days/);
  assert.deepEqual(b.calls.at(-2).slice(6), ["--reason", "PR #41 went back on its arc: it has been open for 3 days since it was handed over"], "its event wait's clear says why");
  assert.deepEqual(await readdir(b.dir), [], "the hand-off is dropped");
  assert.match(b.lines.at(-1), /PR #41 open past 3 days.*back on its arc/);

  const spent = await box(t);
  spent.options.cap = 3;
  spent.options.storytree = async (args) => {
    spent.calls.push(args);
    if (args[2] === "wait" && args.includes("owner") && !args.includes("--why")) throw new Error("an owner wait needs a why");
    return "";
  };
  await handOff(spent);
  spent.looks[41] = red;
  for (let round = 0; round < 4; round++) { await watchOnce(spent.options); spent.live.clear(); }
  assert.deepEqual(spent.calls.at(-3), ["arc", "increment", "unwait", "increment_one", "--for", "event", "--reason", "PR #41 is still red after 3 sessions: it goes to the owner"], "its event wait's clear says why");
  assert.deepEqual(spent.calls.at(-2), ["workspace", "let-go", "41", "--reason", "PR #41 still red after 3 sessions; released by the watcher"], "released before its owner wait");
  assert.deepEqual(spent.calls.at(-1).slice(0, 6), ["arc", "increment", "wait", "increment_one", "--for", "owner"]);
  const why = spent.calls.at(-1)[spent.calls.at(-1).indexOf("--why") + 1];
  assert.match(why ?? "", /PR #41/, "its owner wait carries a why naming the pull request");
  assert.deepEqual(await readdir(spent.dir), [], "the hand-off is dropped once the owner wait is written");
});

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

test("4.24 · a hand-over from another machine runs on the configured machine, in its checkout as written there; with none configured its ssh is refused", async (t) => {
  assert.deepEqual(remoteCommand({ machine: "box", remoteCheckout: "~/src/shop" }, ["hand", "41", "increment_one", "--session", SESSION]),
    ["ssh", ["-o", "BatchMode=yes", "-o", "ConnectTimeout=15", "box", `cd ~/src/shop && node factory/plugins/micks-agent-runner/src/watch.mjs hand 41 increment_one --session ${SESSION}`]]);

  const home = await mkdtemp(join(tmpdir(), "lane-watch-nobox-"));
  t.after(() => removeTemp(home));
  await writeFile(join(home, "agent-pool.json"), JSON.stringify({ lanes: join(home, "lanes") }));
  const lines = [], written = [];
  assert.equal(await main(["handover", "41", "increment_one"], { home, env: { AGENT_POOL_CONFIG: join(home, "agent-pool.json") }, onBox: false, session: SESSION,
    out: (line) => lines.push(line), ownViewOf: async () => view(41), here: async (args) => { written.push(args); return ""; } }), 0);
  assert.match(lines.join("\n"), /names no machine to hand over to .*; handed over through the library instead/);
  assert.deepEqual(written.shift(), ["health", "contracts", "increment_one", "--commit", view(41).headRefOid], "the health preflight uses the pull request's head");
  assert.deepEqual(written.map((args) => args.slice(0, 4)), [["arc", "increment", "wait", "increment_one"], ["workspace", "hold", "41", "--holder"]]);
});

test("14.20 · a hand-over from another machine, on Mick's box configuration, runs the box's watcher from its storytree checkout at factory/plugins/micks-agent-runner/src/watch.mjs, where this checkout holds the watcher", async () => {
  const config = poolConfig({ home: "/home/u", env: { AGENT_POOL_CONFIG: MICKS_CONFIG } });
  const command = remoteCommand(config, ["hand", "41", "increment_one", "--session", SESSION]);
  const named = fileURLToPath(new URL(`../../../../${/ && node (\S+) hand /.exec(command[1].at(-1))?.[1]}`, import.meta.url));
  assert.ok(existsSync(named), `the hand-over command names ${named}, which this checkout does not hold`);
  assert.equal((await import(pathToFileURL(named).href)).remoteCommand, remoteCommand, `${named} is not this checkout's watcher`);
  assert.deepEqual(command,
    ["ssh", ["-o", "BatchMode=yes", "-o", "ConnectTimeout=15", "mint", `cd ~/code/storytree03 && node factory/plugins/micks-agent-runner/src/watch.mjs hand 41 increment_one --session ${SESSION}`]]);
});

const HANDOVER = ["hand", "41", "increment_one", "--session", SESSION];
const handOverVia = (host) => ["ssh", ["-o", "BatchMode=yes", "-o", "ConnectTimeout=15", host, `cd ~/src/shop && node factory/plugins/micks-agent-runner/src/watch.mjs hand 41 increment_one --session ${SESSION}`]];

test("14.24 · a hand-over from another machine signs in to ssh as the `machineUser` that ~/.storytree/agent-pool.json or the file AGENT_POOL_CONFIG names, leaving `machine` the bare host, and as ssh's own user when that file names none or an empty one", async (t) => {
  const home = await mkdtemp(join(tmpdir(), "lane-watch-user-"));
  t.after(() => removeTemp(home));
  await mkdir(join(home, ".storytree"));
  const own = join(home, ".storytree", "agent-pool.json"), named = join(home, "named.json");
  const handOverWith = async (file, fields, env = {}) => {
    await writeFile(file, JSON.stringify({ machine: "box", machineCheckout: "~/src/shop", ...fields }));
    const config = poolConfig({ home, env });
    return { machine: config.machine, command: remoteCommand(config, HANDOVER) };
  };
  assert.deepEqual(await handOverWith(own, { machineUser: "pool-user" }), { machine: "box", command: handOverVia("pool-user@box") });
  assert.deepEqual(await handOverWith(named, { machineUser: "named-user" }, { AGENT_POOL_CONFIG: named }), { machine: "box", command: handOverVia("named-user@box") });
  assert.deepEqual(await handOverWith(own, {}), { machine: "box", command: handOverVia("box") });
  assert.deepEqual(await handOverWith(own, { machineUser: "" }), { machine: "box", command: handOverVia("box") });
});

test("14.24 · a hand-over signs in as box/agent-pool.json's `machineUser` with no machine file, or one naming no `machine` and no `machineUser` of its own, as that file's own `machineUser` when it names one, and never as the box's when it names its own `machine`", async (t) => {
  const home = await mkdtemp(join(tmpdir(), "lane-watch-boxuser-"));
  t.after(() => removeTemp(home));
  const plugin = join(home, "plugin");
  await mkdir(join(plugin, "src"), { recursive: true });
  await mkdir(join(plugin, "box"));
  await mkdir(join(home, ".storytree"));
  await copyFile(fileURLToPath(new URL("./pool-config.mjs", import.meta.url)), join(plugin, "src", "pool-config.mjs"));
  await writeFile(join(plugin, "box", "agent-pool.json"), JSON.stringify({ machine: "boxhost", machineCheckout: "~/src/shop", machineUser: "box-user" }));
  const copy = await import(pathToFileURL(join(plugin, "src", "pool-config.mjs")).href);
  const handOverNow = () => remoteCommand(copy.poolConfig({ home, env: {} }), HANDOVER);
  const handOverWith = async (fields) => {
    await writeFile(join(home, ".storytree", "agent-pool.json"), JSON.stringify(fields));
    return handOverNow();
  };
  assert.deepEqual(handOverNow(), handOverVia("box-user@boxhost"), "no machine file");
  assert.deepEqual(await handOverWith({ lanes: "~/laptop-lanes" }), handOverVia("box-user@boxhost"), "a machine file naming no `machine`");
  assert.deepEqual(await handOverWith({ machineUser: "own-user" }), handOverVia("own-user@boxhost"), "a machine file naming its own `machineUser` and no `machine`");
  assert.deepEqual(await handOverWith({ machine: "other-box", machineCheckout: "~/src/shop" }), handOverVia("other-box"), "a machine file naming its own `machine`");
});

test("4.30 · a hand-over that finds no machine names the file to set it in, and on Windows its library fallback starts storytree through node, not pnpm", async (t) => {
  const home = await mkdtemp(join(tmpdir(), "lane-watch-windows-"));
  t.after(() => removeTemp(home));
  const file = join(home, "agent-pool.json");
  await writeFile(file, JSON.stringify({ lanes: join(home, "lanes") }));
  const lines = [], started = [];
  assert.equal(await main(["handover", "41", "increment_one"], { home, env: { AGENT_POOL_CONFIG: file }, onBox: false, session: SESSION, platform: "win32",
    exec: async (command, args) => { started.push([command, ...args]); return { stdout: "" }; },
    out: (line) => lines.push(line), ownViewOf: async () => view(41) }), 0);
  assert.ok(lines.join("\n").includes(`names no machine to hand over to (set "machine" and "machineCheckout" in ${file})`), lines.join("\n"));
  assert.deepEqual(started.shift(), [process.execPath, "--import", "tsx", "packages/cli/src/bins/storytree.ts", "health", "contracts", "increment_one", "--commit", view(41).headRefOid],
    "the health preflight also starts storytree through node");
  assert.deepEqual(started.map((command) => command.slice(0, 7)), [
    [process.execPath, "--import", "tsx", "packages/cli/src/bins/storytree.ts", "arc", "increment", "wait"],
    [process.execPath, "--import", "tsx", "packages/cli/src/bins/storytree.ts", "workspace", "hold", "41"]]);
});

test("4.26 · a fix session counts as running while its runner runs", () => {
  assert.ok(isFixSession("/usr/bin/node /home/m/.storytree/your-factory/plugins/micks-agent-runner/src/runner.mjs run /l/watch/fix-41-1-brief.md log err"));
  assert.ok(!isFixSession("/usr/bin/node /home/m/.storytree/your-factory/plugins/micks-agent-runner/src/runner.mjs status"));
  assert.ok(isFixSession("/usr/bin/node /home/m/code/storytree03/packages/agent-pool/src/runner.mjs run /l/watch/fix-41-1-brief.md log err"));
  assert.ok(isFixSession("C:\\node.exe D:\\a\\factory\\plugins\\micks-agent-runner\\src\\runner.mjs run C:\\l\\watch\\fix-41-1-brief.md log err"), "a Windows command line");
  assert.ok(!isFixSession("/usr/bin/node /home/m/code/storytree03/packages/agent-pool/src/runner.mjs status"));
  assert.ok(!isFixSession("vim runner.mjs"));
  assert.ok(!isFixSession(""), "a process that is gone");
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
  const unkeyed = (args) => { const at = args.indexOf("--fix"); return at < 0 ? args : args.filter((_, i) => i !== at && i !== at + 1); };
  const reds = b.calls.map((args, i) => [unkeyed(args), where[i]]).filter(([[family, verb]]) => family === "workspace" && verb === "red");
  assert.deepEqual(reds, [
    [["workspace", "red", "41", "--increment", "increment_one", "--head", "h1", "--check", "verify on Windows"], arm],
    [["workspace", "red", "42", "--increment", "increment_two", "--head", "h1", "--conflict"], undefined],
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

test("14.10 · the watcher keys each red it starts a fix session for, fix-<pr>-<n>, and hands that key to the fix session's runner; a review session's red and runner carry none", async (t) => {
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
  const [fixArgs, reviewArgs] = started;
  const after = (args, flag) => args[args.indexOf(flag) + 1];
  assert.equal(after(fixArgs, "--name"), "Fix PR #7, session 2");
  assert.equal(after(fixArgs, "--fix"), "7:increment_one:fix-7-2", "the runner is handed the pull request, the increment and the key");
  assert.ok(!reviewArgs.includes("--fix"), "a review session's runner is handed no fix key");
});

test("16.5 · every watcher workspace red call carries the pull request's head, a review session's also carries --review, and each fix call keeps its fix key and carries no --review", async (t) => {
  const b = await box(t);
  await handOff(b);
  b.looks[41] = red;
  for (let round = 0; round < 3; round++) { await watchOnce(b.options); b.live.clear(); }
  await recordVerdict({ dir: b.dir, pr: 41, kind: "fix", summary: "the cache test reads a stale key" });
  await watchOnce(b.options);

  const reds = b.calls.filter(([family, verb]) => family === "workspace" && verb === "red");
  const after = (args, flag) => args.includes(flag) ? args[args.indexOf(flag) + 1] : undefined;
  assert.equal(reds.length, 4, "fix, fix, review, fix");
  assert.deepEqual(reds.map((args) => [after(args, "--head"), args.includes("--review"), after(args, "--fix")]), [
    ["h1", false, "fix-41-1"],
    ["h1", false, "fix-41-2"],
    ["h1", true, undefined],
    ["h1", false, "fix-41-4"],
  ]);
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

test("4.29 · a failed check is read as its CI run when every failed check names an Actions run", () => {
  const options = { since: minutes(-60), now: at, graceMs: 10 * 60_000 };
  const job = (name, run) => ({ ...failed, name, detailsUrl: `https://github.com/storytree-ai/storytree/actions/runs/${run}/job/7${run}` });
  assert.deepEqual(readPull(pull({ checks: [passed, job("verify on macOS", 5), job("verify", 5)] }), options).runs, [5]);
  assert.equal(readPull(pull({ checks: [job("verify on macOS", 5), failed] }), options).runs, undefined);
});

test("4.31 · a green, unheld pull request outside the merge queue reads as stranded; a held, pending, queued, unverified or just-removed one does not", () => {
  const options = { since: minutes(-60), now: at, graceMs: 10 * 60_000 };
  const skipped = { __typename: "CheckRun", name: "automerge", status: "COMPLETED", conclusion: "SKIPPED" };
  assert.deepEqual(readPull(pull({ checks: [passed, skipped] }), options), { state: "pending", head: "h1", stranded: "PR_41" });
  assert.equal(readPull(pull({ checks: [passed, skipped], draft: true }), options).stranded, undefined, "a draft is held");
  assert.equal(readPull(pull({ checks: [passed, skipped], labels: ["hold"] }), options).stranded, undefined, "the hold label holds it");
  assert.equal(readPull(pull({ checks: [passed, skipped], queued: true }), options).stranded, undefined, "already queued");
  assert.equal(readPull(pull({ checks: [passed, { ...skipped, status: "IN_PROGRESS", conclusion: null }] }), options).stranded, undefined, "automerge may still land it");
  assert.equal(readPull(pull({ checks: [skipped] }), options).stranded, undefined, "verify has not passed");
  assert.equal(readPull(pull({ checks: [passed], removed: [{ createdAt: minutes(-5), reason: "failed_checks" }] }), options).stranded, undefined, "the requeue's grace");
  assert.equal(readPull(pull({ checks: [passed, failed] }), options).state, "red");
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

test("16.1 · an open, unheld pull request out of the merge queue with no check run on its head reads as jobless", () => {
  const options = { since: minutes(-60), now: at, graceMs: 10 * 60_000 };
  const status = { __typename: "StatusContext", context: "license", state: "SUCCESS" };
  assert.deepEqual(readPull(pull({ checks: [] }), options), { state: "pending", head: "h1", jobless: true });
  assert.equal(readPull(pull({ checks: [status] }), options).jobless, true, "a status that is no Actions job starts none");
  assert.equal(readPull(pull({ checks: [{ ...passed, status: "QUEUED", conclusion: null }] }), options).jobless, undefined, "a queued job is a job");
  assert.equal(readPull(pull({ checks: [], draft: true }), options).jobless, undefined, "a draft is held");
  assert.equal(readPull(pull({ checks: [], labels: ["hold"] }), options).jobless, undefined, "the hold label holds it");
  assert.equal(readPull(pull({ checks: [], queued: true }), options).jobless, undefined, "the queue runs its own checks");
});

test("16.1 · a head with another workflow's finished check run reads as jobless when an Actions run of it is queued with no check run, and not when only apps' suites with no workflow run are queued", () => {
  const options = { since: minutes(-60), now: at, graceMs: 10 * 60_000 };
  assert.deepEqual(readPull(pull({ checks: [sibling], suites: stuckSuites }), options), { state: "pending", head: "h1", jobless: true });
  assert.equal(readPull(pull({ checks: [sibling], suites: appSuites }), options).jobless, undefined, "an app that runs no check is no run without a job");
  assert.equal(readPull(pull({ checks: [sibling], suites: [...appSuites, suite("github-actions", { runs: 1, status: "COMPLETED", conclusion: "SUCCESS", run: 5 })] }), options).jobless, undefined, "a healthy head");
  assert.equal(readPull(pull({ checks: [sibling], suites: [...appSuites, suite("github-actions", { runs: 1, run: 6 })] }), options).jobless, undefined, "a queued run with a check run has its job");
  assert.equal(readPull(pull({ checks: [sibling], suites: [...appSuites, suite("github-actions", { status: "COMPLETED", conclusion: "CANCELLED", run: 7 })] }), options).jobless, undefined, "only a queued suite is waiting for a job");
  assert.equal(readPull(pull({ checks: [sibling], suites: stuckSuites, draft: true }), options).jobless, undefined, "a draft is held");
  assert.equal(readPull(pull({ checks: [sibling], suites: stuckSuites, labels: ["hold"] }), options).jobless, undefined, "the hold label holds it");
  assert.equal(readPull(pull({ checks: [sibling], suites: stuckSuites, queued: true }), options).jobless, undefined, "the queue runs its own checks");
});

test("16.1 · the watcher asks GitHub for each check suite's app, workflow run and check run count beside the head's checks, and reads the answer's stuck run as jobless", { skip: process.platform !== "linux" && "platform:linux: the fake gh is a bash script" }, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "lane-watch-suites-"));
  t.after(() => removeTemp(dir));
  const bin = join(dir, "bin");
  await mkdir(bin);
  const raw = pull({ checks: [sibling], suites: stuckSuites });
  await writeFile(join(bin, "answer.json"), JSON.stringify({ data: { repository: { pullRequest: raw } } }));
  await writeFile(join(bin, "gh"), `#!/usr/bin/env bash
for arg in "$@"; do case "$arg" in query=*) printf '%s' "\${arg#query=}" > "$(dirname "$0")/query";; esac; done
cat "$(dirname "$0")/answer.json"
`);
  await chmod(join(bin, "gh"), 0o755);
  const path = process.env.PATH;
  t.after(() => { process.env.PATH = path; });
  process.env.PATH = [bin, path].join(delimiter);
  const found = await lookOnGitHub(41, { repo: dir, since: minutes(-60), now: () => at, graceMs: 10 * 60_000 });
  const query = await readFile(join(bin, "query"), "utf8");
  const asked = query.slice(Math.max(0, query.indexOf("checkSuites")));
  assert.match(query, /checkSuites\(first: \d+\)/, "the head's check suites are asked for");
  for (const field of ["status", "conclusion", "app { slug }", "workflowRun { databaseId }", "checkRuns { totalCount }"]) assert.ok(asked.includes(field), `the query's checkSuites asks for ${field}: ${query}`);
  assert.deepEqual(found, { state: "pending", head: "h1", jobless: true });
});

test("16.1 · the watcher flips a pull request jobless for 30 minutes to draft and back, once on its head", async (t) => {
  const b = await box(t);
  const flipped = [];
  let refuse = false;
  b.options.retrigger = async (pr, on) => { if (refuse) throw new Error("gh: not allowed"); flipped.push([pr, on]); };
  await handOff(b);
  b.looks[41] = { state: "pending", head: "h1", jobless: true };
  await watchOnce(b.options);
  b.tick(29 * 60_000);
  await watchOnce(b.options);
  assert.deepEqual(flipped, [], "not before 30 minutes without a job");
  b.tick(2 * 60_000);
  await watchOnce(b.options);
  assert.deepEqual(flipped, [[41, "storytree-ai/storytree"]]);
  assert.match(b.lines.at(-1), /PR #41: no CI job on h1 in 31 minutes: flipped to draft and back/);
  assert.equal((await saved(b)).jobless.retriggered, new Date(at + 31 * 60_000).toISOString());
  b.tick(60 * 60_000);
  await watchOnce(b.options);
  assert.equal(flipped.length, 1, "once on a head");
  assert.equal(b.fixes.length, 0);

  b.looks[41] = { state: "pending", head: "h1" };
  await watchOnce(b.options);
  assert.equal((await saved(b)).jobless, undefined, "a job started: the watch for one is over");
  refuse = true;
  b.looks[41] = { state: "pending", head: "h2", jobless: true };
  await watchOnce(b.options);
  b.tick(31 * 60_000);
  await watchOnce(b.options);
  await watchOnce(b.options);
  assert.equal(b.lines.filter((line) => /refused/.test(line)).length, 1, "a refused flip is said once, not tried again");
});

test("16.1 · a flip to draft and back tries ready three times, and says a pull request it left a draft", async () => {
  const calls = [];
  let fails = 2;
  const gh = async (args) => { calls.push(args.join(" ")); if (!args.includes("--undo") && fails-- > 0) throw new Error("HTTP 502\nmore"); };
  await flipDraft(41, { gh, pause: async () => {} });
  const here = "-R storytree-ai/storytree";
  assert.deepEqual(calls, [`pr ready 41 --undo ${here}`, `pr ready 41 ${here}`, `pr ready 41 ${here}`, `pr ready 41 ${here}`]);
  fails = 3;
  await assert.rejects(flipDraft(41, { gh, pause: async () => {} }), /^Error: left as a draft: HTTP 502$/);
  calls.length = 0;
  fails = 0;
  await flipDraft(7, { gh, pause: async () => {}, home: "storytree-ai/docflow" });
  assert.deepEqual(calls, ["pr ready 7 --undo -R storytree-ai/docflow", "pr ready 7 -R storytree-ai/docflow"]);
});

test("16.1 · the box's own flip runs gh pr ready --undo and then gh pr ready, both naming the pull request's repository", { skip: process.platform !== "linux" && "platform:linux: the fake gh is a bash script" }, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "lane-watch-flip-"));
  t.after(() => removeTemp(dir));
  const bin = join(dir, "bin");
  await mkdir(bin);
  await writeFile(join(bin, "gh"), `#!/usr/bin/env bash
printf '%s\\n' "$*" >> "$(dirname "$0")/asked"
`);
  await chmod(join(bin, "gh"), 0o755);
  const path = process.env.PATH;
  t.after(() => { process.env.PATH = path; });
  process.env.PATH = [bin, path].join(delimiter);
  const pool = join(dir, "pool.json");
  await writeFile(pool, JSON.stringify({ checkout: dir }));
  await boxDefaults({ home: dir, env: { LANES_DIR: dir, AGENT_POOL_CONFIG: pool } }).retrigger(41, "storytree-ai/docflow");
  assert.equal(await readFile(join(bin, "asked"), "utf8"), "pr ready 41 --undo -R storytree-ai/docflow\npr ready 41 -R storytree-ai/docflow\n");
});

const docflow = { folder: "/srv/docflow", name: "docflow", repo: "storytree-ai/docflow" };
async function flippedJobless(t, count) {
  const b = await box(t);
  const read = [], told = [];
  b.options.retrigger = async () => {};
  b.options.workflows = async (repo) => { read.push(repo); return count(); };
  const plain = b.options.storytree;
  b.options.storytree = async (args, at) => { told.push([args, at]); return plain(args, at); };
  await hand({ ...b.options, pr: 1, increment: "increment_docflow", session: SESSION, project: docflow, startWatcher: async () => {} });
  b.looks[1] = { state: "pending", head: "h1", jobless: true, branch: "claude/increment-docflow" };
  await watchOnce(b.options);
  b.tick(31 * 60_000);
  await watchOnce(b.options);
  const flipped = b.lines.length;
  return { b, read, told, flipped };
}
const ownerWaits = (b) => b.calls.filter((args) => args.slice(0, 3).join(" ") === "arc increment wait" && args[5] === "owner");
const ownerClears = (b) => b.calls.filter((args) => args.slice(0, 3).join(" ") === "arc increment unwait" && args[5] === "owner");

test("16.3 · a hand-off still jobless 10 minutes after its flip, on a repository with no workflow, reads its workflows once and puts its increment on one owner wait to wire CI or merge it, said once", async (t) => {
  const { b, read, told, flipped } = await flippedJobless(t, () => 0);
  b.tick(9 * 60_000);
  await watchOnce(b.options);
  assert.deepEqual(read, [], "not read within 10 minutes of the flip");
  assert.deepEqual(ownerWaits(b), []);
  b.tick(2 * 60_000);
  await watchOnce(b.options);
  assert.deepEqual(read, ["storytree-ai/docflow"], "its own repository's workflows are read");
  const [wait] = ownerWaits(b);
  assert.deepEqual(wait.slice(0, 7), ["arc", "increment", "wait", "increment_docflow", "--for", "owner", "--note"]);
  assert.match(wait[7], /PR #1\b/);
  assert.match(wait[7], /\bCI\b/);
  assert.match(wait[7], /merge/i);
  assert.equal(wait[8], "--why");
  assert.notEqual(wait[9].trim(), "");
  assert.equal(wait.length, 10);
  assert.deepEqual(told.find(([args]) => args === wait)[1], docflow,"the wait is written to the repository's own library");
  for (let round = 0; round < 3; round++) { b.tick(20 * 60_000); await watchOnce(b.options); }
  assert.deepEqual(read, ["storytree-ai/docflow"], "read once on the head");
  assert.equal(ownerWaits(b).length, 1, "one owner wait");
  assert.equal(b.lines.length - flipped, 1, "said once");
  assert.match(b.lines.at(-1), /PR #1\b/);
});

const isWaitsRead = (args) => args.join(" ") === "library read increment_docflow --field waitsFor";
const ownerWait = { releaser: "owner", note: "Wire CI into storytree-ai/docflow, or merge PR #1 yourself." };
function readsWaits(b, waits) {
  const reads = [], inner = b.options.storytree;
  b.options.storytree = async (args, where) => {
    if (!isWaitsRead(args)) return inner(args, where);
    reads.push(where);
    const list = waits();
    return typeof list === "string" ? list : JSON.stringify(list);
  };
  return reads;
}
async function giveUpAssertions(b) {
  const names = b.calls.map((args) => args.slice(0, 3).join(" "));
  const edit = b.calls.find((args) => args.slice(0, 3).join(" ") === "arc increment edit");
  assert.ok(edit, "residue written onto its arc");
  assert.deepEqual(edit.slice(0, 4), ["arc", "increment", "edit", "increment_docflow"]);
  assert.ok(b.calls.some((args) => args.slice(0, 3).join(" ") === "arc increment unwait" && args[5] === "event"), "its event wait is cleared");
  const letGo = b.calls.findLast((args) => args.slice(0, 2).join(" ") === "workspace let-go");
  assert.ok(letGo, `its claims are let go (calls: ${names.join(", ")})`);
  assert.equal(letGo[2], "1");
  assert.deepEqual(await readdir(b.dir), [], "the hand-off is no longer watched");
}

test("16.3 · past three days, a hand-off whose increment no longer waits on the owner (its wait cleared or moved onto other work) is given back to its arc, though its old head never ran a job", async (t) => {
  const cases = [["no waits", () => ""], ["an empty list", () => []], ["only another wait", () => [{ releaser: "event", note: "PR #2 merging" }]], ["the library's refusal for an increment with no waits", () => { throw new Error('increment_docflow has no field "waitsFor"; its fields are body, title, status'); }]];
  for (const [name, waits] of cases) {
    const { b } = await flippedJobless(t, () => 0);
    let standing = true;
    const reads = readsWaits(b, () => (standing ? [ownerWait] : waits()));
    b.tick(11 * 60_000);
    await watchOnce(b.options);
    assert.equal(ownerWaits(b).length, 1, name);
    b.calls.length = 0;
    b.tick(3 * 86_400_000);
    await watchOnce(b.options);
    assert.deepEqual(await readdir(b.dir), ["1.json"], `${name}: its wait stands, so it is held`);
    standing = false;
    b.tick(61 * 60_000);
    await watchOnce(b.options);
    await giveUpAssertions(b);
    assert.ok(reads.length >= 1, `${name}: its waits were read at its own library`);
    assert.deepEqual(reads.at(-1), docflow, `${name}: read at the hand-off's library`);
    assert.match(b.lines.at(-1), /PR #1\b.*back on its arc/, name);
  }
});

test("16.3 · past three days, a hand-off whose waits cannot be read for any other reason stays held and its waits are tried again after the hour", async (t) => {
  const { b } = await flippedJobless(t, () => 0);
  let failure = null;
  const reads = readsWaits(b, () => { if (failure) throw failure; return [ownerWait]; });
  b.tick(11 * 60_000);
  await watchOnce(b.options);
  assert.equal(ownerWaits(b).length, 1);
  b.calls.length = 0;
  failure = new Error("connection refused");
  b.tick(3 * 86_400_000);
  await watchOnce(b.options);
  const first = reads.length;
  assert.equal(first, 1, "its waits are read");
  const unread = () => b.lines.filter((line) => /PR #1\b.*waits could not be read.*connection refused/.test(line));
  assert.equal(unread().length, 1, `said once that its waits could not be read (lines: ${b.lines.join(" | ")})`);
  assert.ok(!b.calls.some((args) => args.slice(0, 3).join(" ") === "arc increment edit"), "not given up on a failed read");
  assert.ok(!b.calls.some(([, verb]) => verb === "let-go"), "its claims are held");
  assert.deepEqual(await readdir(b.dir), ["1.json"], "still watched");
  b.tick(30 * 60_000);
  await watchOnce(b.options);
  assert.equal(reads.length, first, "not tried again within the hour");
  assert.equal(unread().length, 1, "not said again within the hour");
  b.tick(31 * 60_000);
  await watchOnce(b.options);
  assert.equal(reads.length, first + 1, "tried again after the hour");
  assert.equal(unread().length, 2, "said once for each failed read");
  assert.deepEqual(await readdir(b.dir), ["1.json"], "still held while the read fails");
  failure = new Error('increment_docflow has no field "waitsFor"; its fields are body, title');
  b.tick(61 * 60_000);
  await watchOnce(b.options);
  await giveUpAssertions(b);
});

test("16.3 · past three days, a hand-off whose owner wait stands but whose repository now has a workflow is given back to its arc and its owner wait cleared", async (t) => {
  let count = 0;
  const { b } = await flippedJobless(t, () => count);
  readsWaits(b, () => [ownerWait]);
  b.tick(11 * 60_000);
  await watchOnce(b.options);
  assert.equal(ownerWaits(b).length, 1);
  b.calls.length = 0;
  count = 2;
  const said = b.lines.length;
  b.tick(3 * 86_400_000);
  await watchOnce(b.options);
  await giveUpAssertions(b);
  const workflowLines = b.lines.slice(said).filter((line) => /PR #1\b.*storytree-ai\/docflow now has a workflow/.test(line));
  assert.equal(workflowLines.length, 1, `said once that its repository now has a workflow (lines: ${b.lines.slice(said).join(" | ")})`);
  const [clear] = ownerClears(b);
  assert.ok(clear, "its owner wait is cleared");
  assert.deepEqual(clear.slice(0, 6), ["arc", "increment", "unwait", "increment_docflow", "--for", "owner"]);
  assert.equal(clear[6], "--reason");
  assert.match(clear[7], /PR #1\b/);
  assert.equal(ownerClears(b).length, 1, "cleared once");
});

test("16.3 · past three days, a hand-off's no-workflow wait is read again at most once an hour, its workflows and its waits each once per look", async (t) => {
  const { b, read } = await flippedJobless(t, () => 0);
  const reads = readsWaits(b, () => [ownerWait]);
  b.tick(11 * 60_000);
  await watchOnce(b.options);
  assert.equal(ownerWaits(b).length, 1);
  assert.deepEqual(read, ["storytree-ai/docflow"]);
  const before = reads.length;
  b.tick(3 * 86_400_000);
  await watchOnce(b.options);
  assert.equal(reads.length - before, 1, "read again on the first look past three days");
  assert.equal(read.length, 2, "workflows read again with it");
  for (let look = 0; look < 5; look++) { b.tick(10 * 60_000); await watchOnce(b.options); }
  assert.equal(reads.length - before, 1, "no second read within the hour");
  assert.equal(read.length, 2, "workflows not read again within the hour");
  b.tick(15 * 60_000);
  await watchOnce(b.options);
  assert.equal(reads.length - before, 2, "read again once the hour has passed");
  assert.equal(read.length, 3);
  assert.deepEqual(await readdir(b.dir), ["1.json"], "the wait still stands: still held");
});

test("16.3 · while its no-workflow owner wait stands, a jobless hand-off is not given back to its arc past three days, stays watched, and its merge closes the increment", async (t) => {
  const { b } = await flippedJobless(t, () => 0);
  readsWaits(b, () => [ownerWait]);
  b.tick(11 * 60_000);
  await watchOnce(b.options);
  assert.equal(ownerWaits(b).length, 1);
  b.calls.length = 0;
  b.tick(3 * 86_400_000);
  await watchOnce(b.options);
  assert.ok(!b.calls.some((args) => args.slice(0, 3).join(" ") === "arc increment edit"), "no residue written back onto its arc");
  assert.ok(!b.calls.some((args) => args.slice(0, 3).join(" ") === "arc increment unwait" && args[5] === "event"), "its event wait is not cleared for going back on its arc");
  assert.ok(!b.calls.some(([, verb]) => verb === "let-go"), "its claims are held");
  assert.deepEqual(await readdir(b.dir), ["1.json"], "still watched");
  b.looks[1] = { state: "merged", head: "h1" };
  await watchOnce(b.options);
  assert.ok(b.calls.some((args) => args.join(" ") === "arc increment close increment_docflow --disposition landed --pr 1"), "its merge closes the increment");
});

test("16.3 · a job starting on a hand-off under its no-workflow owner wait clears that wait, once, and says so once", async (t) => {
  const { b } = await flippedJobless(t, () => 0);
  b.tick(11 * 60_000);
  await watchOnce(b.options);
  assert.equal(ownerWaits(b).length, 1);
  const waited = b.lines.length;
  b.looks[1] = { state: "pending", head: "h1", branch: "claude/increment-docflow" };
  await watchOnce(b.options);
  await watchOnce(b.options);
  const clears = ownerClears(b);
  assert.equal(clears.length, 1);
  assert.deepEqual(clears[0].slice(0, 7), ["arc", "increment", "unwait", "increment_docflow", "--for", "owner", "--reason"]);
  assert.match(clears[0][7], /PR #1\b/);
  assert.equal(b.lines.length - waited, 1, "said once");
  assert.match(b.lines.at(-1), /PR #1\b/);
});

test("16.3 · an owner wait the library refuses is said, once, and the look goes on without trying it again on that head", async (t) => {
  const { b, read } = await flippedJobless(t, () => 0);
  const inner = b.options.storytree;
  b.options.storytree = async (args, at) => {
    if (args.slice(0, 3).join(" ") === "arc increment wait" && args[5] === "owner") { b.calls.push(args); throw new Error("increment_docflow is held by another wait\nmore"); }
    return inner(args, at);
  };
  for (let round = 0; round < 3; round++) { b.tick(11 * 60_000); await watchOnce(b.options); }
  assert.equal(ownerWaits(b).length, 1, "tried once");
  assert.deepEqual(read, ["storytree-ai/docflow"]);
  const said = b.lines.filter((line) => /refused/.test(line));
  assert.equal(said.length, 1, "said once");
  assert.match(said[0], /increment_docflow is held by another wait$/);
});

test("16.3 · a repository's workflow count is its .github/workflows entries ending .yml or .yaml, none for a missing folder, and any other failure is thrown", async () => {
  const { workflowCount } = await import("./watch.mjs");
  assert.equal(typeof workflowCount, "function", "watch.mjs exports workflowCount");
  const asked = [];
  const listing = [{ name: "ci.yml" }, { name: "land.yaml" }, { name: "README.md" }, { name: "ci.yml.bak" }, { name: "notes.xyml" }, { name: "old.yamlx" }];
  assert.equal(await workflowCount("storytree-ai/docflow", { gh: async (args) => { asked.push(args); return { stdout: JSON.stringify(listing) }; } }), 2);
  assert.deepEqual(asked, [["api", "repos/storytree-ai/docflow/contents/.github/workflows"]]);
  assert.equal(await workflowCount("storytree-ai/docflow", { gh: async () => ({ stdout: "[]" }) }), 0);
  const missing = Object.assign(new Error("gh failed"), { stderr: "gh: Not Found (HTTP 404)" });
  assert.equal(await workflowCount("storytree-ai/docflow", { gh: async () => { throw missing; } }), 0, "no .github/workflows: no workflow");
  const forbidden = Object.assign(new Error("gh failed"), { stderr: "gh: Resource not accessible (HTTP 403)" });
  await assert.rejects(workflowCount("storytree-ai/docflow", { gh: async () => { throw forbidden; } }), (error) => error === forbidden);
});

test("16.3 · a repository whose workflows cannot be read gets no owner wait and is read once on the head", async (t) => {
  const { b, read } = await flippedJobless(t, () => { throw new Error("gh: HTTP 404"); });
  for (let round = 0; round < 4; round++) { b.tick(11 * 60_000); await watchOnce(b.options); }
  assert.deepEqual(read, ["storytree-ai/docflow"], "read once on the head");
  assert.deepEqual(ownerWaits(b), []);
});

test("16.7 · a hand-off still jobless 10 minutes after its flip, on a repository with workflows, reads them once and puts its increment on one owner wait to check Actions or merge it, said once", async (t) => {
  const { b, read, told, flipped } = await flippedJobless(t, () => 2);
  b.tick(9 * 60_000);
  await watchOnce(b.options);
  assert.deepEqual(read, [], "not read within 10 minutes of the flip");
  assert.deepEqual(ownerWaits(b), []);
  b.tick(2 * 60_000);
  await watchOnce(b.options);
  assert.deepEqual(read, ["storytree-ai/docflow"], "its own repository's workflows are read");
  const [wait] = ownerWaits(b);
  assert.ok(wait, `an owner wait is set (calls: ${b.calls.map((args) => args.slice(0, 3).join(" ")).join(", ")})`);
  assert.deepEqual(wait.slice(0, 7), ["arc", "increment", "wait", "increment_docflow", "--for", "owner", "--note"]);
  assert.match(wait[7], /PR #1\b/);
  assert.match(wait[7], /workflows? that (started|ran|has) no run|workflows.*no run/i);
  assert.match(wait[7], /Actions/);
  assert.match(wait[7], /enabled|allowed/i);
  assert.match(wait[7], /settings/i);
  assert.match(wait[7], /merge/i);
  assert.equal(wait[8], "--why");
  assert.match(wait[9], /increment_docflow/);
  assert.equal(wait.length, 10);
  assert.deepEqual(told.find(([args]) => args === wait)[1], docflow, "the wait is written to the repository's own library");
  for (let round = 0; round < 3; round++) { b.tick(20 * 60_000); await watchOnce(b.options); }
  assert.deepEqual(read, ["storytree-ai/docflow"], "read once on the head");
  assert.equal(ownerWaits(b).length, 1, "one owner wait, no second on a second look");
  assert.equal(b.lines.length - flipped, 1, "said once");
  assert.match(b.lines.at(-1), /PR #1\b/);
});

test("16.7 · past three days, a hand-off whose owner wait stands on a repository whose workflow count is above zero is not given back to its arc and its owner wait is not cleared", async (t) => {
  const { b } = await flippedJobless(t, () => 2);
  const reads = readsWaits(b, () => [ownerWait]);
  b.tick(11 * 60_000);
  await watchOnce(b.options);
  assert.equal(ownerWaits(b).length, 1, "its owner wait is set");
  b.calls.length = 0;
  b.tick(3 * 86_400_000);
  await watchOnce(b.options);
  b.tick(61 * 60_000);
  await watchOnce(b.options);
  assert.ok(reads.length >= 1, "its waits were read past three days");
  assert.deepEqual(ownerClears(b), [], "its owner wait is not cleared");
  assert.ok(!b.calls.some((args) => args.slice(0, 3).join(" ") === "arc increment edit"), "no residue written back onto its arc");
  assert.ok(!b.calls.some((args) => args.slice(0, 3).join(" ") === "arc increment unwait" && args[5] === "event"), "its event wait is not cleared");
  assert.ok(!b.calls.some(([, verb]) => verb === "let-go"), "its claims are held");
  assert.deepEqual(await readdir(b.dir), ["1.json"], "still watched");
});

test("16.7 · past three days, a hand-off whose increment no longer waits on the owner is given back to its arc though its repository has workflows", async (t) => {
  const { b } = await flippedJobless(t, () => 2);
  let standing = true;
  readsWaits(b, () => (standing ? [ownerWait] : []));
  b.tick(11 * 60_000);
  await watchOnce(b.options);
  assert.equal(ownerWaits(b).length, 1, "its owner wait is set");
  b.calls.length = 0;
  b.tick(3 * 86_400_000);
  await watchOnce(b.options);
  assert.deepEqual(await readdir(b.dir), ["1.json"], "its wait stands, so it is held");
  standing = false;
  b.tick(61 * 60_000);
  await watchOnce(b.options);
  await giveUpAssertions(b);
});

test("16.7 · a job starting on a hand-off under its workflows-never-ran owner wait clears that wait, once, and says so once", async (t) => {
  const { b } = await flippedJobless(t, () => 2);
  b.tick(11 * 60_000);
  await watchOnce(b.options);
  assert.equal(ownerWaits(b).length, 1, "its owner wait is set");
  const waited = b.lines.length;
  b.looks[1] = { state: "pending", head: "h1", branch: "claude/increment-docflow" };
  await watchOnce(b.options);
  await watchOnce(b.options);
  const clears = ownerClears(b);
  assert.equal(clears.length, 1);
  assert.deepEqual(clears[0].slice(0, 7), ["arc", "increment", "unwait", "increment_docflow", "--for", "owner", "--reason"]);
  assert.match(clears[0][7], /PR #1\b/);
  assert.equal(b.lines.length - waited, 1, "said once");
  assert.match(b.lines.at(-1), /PR #1\b/);
});

test("16.7 · an owner wait the library refuses, on a repository with workflows, is said once and not tried again on that head", async (t) => {
  const { b, read } = await flippedJobless(t, () => 2);
  const inner = b.options.storytree;
  b.options.storytree = async (args, at) => {
    if (args.slice(0, 3).join(" ") === "arc increment wait" && args[5] === "owner") { b.calls.push(args); throw new Error("increment_docflow is held by another wait\nmore"); }
    return inner(args, at);
  };
  for (let round = 0; round < 3; round++) { b.tick(11 * 60_000); await watchOnce(b.options); }
  assert.equal(ownerWaits(b).length, 1, "tried once");
  assert.deepEqual(read, ["storytree-ai/docflow"]);
  const said = b.lines.filter((line) => /refused/.test(line));
  assert.equal(said.length, 1, "said once");
  assert.match(said[0], /increment_docflow is held by another wait$/);
});

test("4.32 · a pull request whose head is not on this repository, or whose head GitHub does not say, is never handed over, adopted, landed or fixed", async (t) => {
  const options = { since: minutes(-60), now: at, graceMs: 0 };
  assert.equal(readPull(pull({ state: "MERGED", cross: true, from: "mallory/storytree" }), options).state, "foreign", "a fork's merge closes nothing");
  assert.equal(readPull(pull({ checks: [failed], cross: null }), options).state, "foreign", "no isCrossRepository: never this repository's");
  assert.equal(readPull(pull({ checks: [failed], from: null }), options).state, "foreign", "no head repository");

  const b = await box(t);
  await handOff(b);
  b.calls.length = 0;
  b.looks[41] = readPull(pull({ state: "MERGED", cross: true, from: "mallory/storytree" }), options);
  await watchOnce(b.options);
  assert.ok(!b.calls.some(([, , verb]) => verb === "close"), "the increment is not closed");
  assert.deepEqual(b.calls.map((args) => args.slice(0, 3)), [["arc", "increment", "unwait"], ["workspace", "let-go", "41"]]);
  assert.deepEqual(b.calls[0].slice(6), ["--reason", "PR #41's head is not on storytree-ai/storytree"], "its event wait's clear says why");
  assert.deepEqual(await readdir(b.dir), [], "it is no longer watched");
  assert.equal(b.fixes.length, 0);

  const lines = [];
  const handBox = (viewOf) => ({ dir: b.dir, now: b.options.now, out: (line) => lines.push(line), storytree: b.options.storytree, viewOf,
    project: async () => undefined, pidFile: join(b.dir, "pid"), argsOf: async () => "", startWatcher: async () => 1 });
  b.calls.length = 0;
  assert.equal(await main(["hand", "43", "increment_three", "--session", SESSION], handBox(async (pr) => view(pr, { cross: true, owner: "mallory" }))), 1);
  assert.equal(await main(["hand", "43", "increment_three", "--session", SESSION], handBox(async (pr) => ({ ...view(pr), isCrossRepository: undefined }))), 1);
  assert.equal(await main(["hand", "43", "increment_three", "--session", SESSION], handBox(async () => { throw new Error("gh: not found"); })), 1, "GitHub not answering refuses too");
  assert.match(lines.join("\n"), /not handed over: PR #43's head is not on storytree-ai\/storytree/);
  assert.deepEqual(b.calls, [], "nothing waits on it and no claim is held for it");
  assert.deepEqual(await readdir(b.dir), []);

  const sshed = [], written = [];
  const away = { onBox: false, session: SESSION, out: (line) => lines.push(line), remote: async (args) => { sshed.push(args); return ""; }, here: async (args) => { written.push(args); return ""; } };
  assert.equal(await main(["handover", "43", "increment_three"], { ...away, ownViewOf: async (pr) => view(pr, { cross: true, owner: "mallory" }) }), 1);
  assert.deepEqual([sshed, written], [[], []], "a fork's pull request is refused before the box or the library is asked");
  const refusing = await handOver({ pr: 43, increment: "increment_three", session: SESSION, onBox: false, local: async () => {},
    remote: async () => { throw Object.assign(new Error("Command failed: ssh"), { stdout: "not handed over: PR #43's head is not on storytree-ai/storytree\n" }); },
    library: async (args) => { written.push(args); return []; } });
  assert.equal(refusing.code, 1);
  assert.deepEqual(written, [], "the box's refusal is not taken round through the library");

  const waits = `  - event  PR #44 is open and green and handed to the box's watcher through the library by session ${SESSION}, which closes this on its merge or starts a fix session on a red. — increment_four  The four, on arc_a  An arc; check back 2026-10-13\n`;
  const adopt = await box(t);
  adopt.options.storytree = async (args) => { adopt.calls.push(args); return args[1] === "waits" ? waits : ""; };
  await adoptRequests({ ...adopt.options, viewOf: async () => { throw new Error("gh: timed out"); } });
  assert.deepEqual(await readdir(adopt.dir), [], "a head GitHub cannot be asked about is not adopted");
  await adoptRequests({ ...adopt.options, viewOf: async (pr) => view(pr, { cross: true, owner: "mallory" }) });
  assert.deepEqual(await readdir(adopt.dir), [], "a fork's is refused");
  assert.deepEqual(adopt.calls.filter(([, verb]) => verb !== "waits").map((args) => args.slice(0, 3)),
    [["arc", "increment", "unwait"], ["workspace", "let-go", "44"]], "its wait and held claims are let go");
  assert.deepEqual(adopt.calls.find(([, , verb]) => verb === "unwait").slice(6), ["--reason", "PR #44 is not watched (PR #44's head is not on storytree-ai/storytree, or GitHub did not say where it is)"], "its wait's clear says why");
});

const logged = (...lines) => lines.map((line) => `2026-10-24T01:41:17.7416938Z ${line}`).join("\n");
const job = (name, log, conclusion = "failure") => ({ name, conclusion, steps: 9, log });
const ci = (jobs, id = 5, attempt = 1) => ({ id, attempt, repo: "storytree-ai/storytree", jobs });
const flaky = ({ head = "h1", tests = ["4.17 · a browser draws"], units = ["packages/forest-world"], run = 5, attempt = 1, outside = true } = {}) => ({ ...red, head,
  failures: { outside, units, tests, runs: [{ id: run, attempt, repo: "storytree-ai/storytree" }], key: `${run}:${attempt}` } });

test("4.34 · a red's failing units and tests are read from its red jobs' logs, and it is outside the pull request's reach only when every failing unit is a package it does not change", () => {
  const reach = reachOf(["packages/library/src/a.ts", "apps/desktop/src/b.ts", ".github/workflows/ci.yml", "pnpm-lock.yaml"]);
  assert.deepEqual([...reach].sort(), ["apps/desktop", "packages/library"]);
  const windows = job("verify on Windows 2/2", logged("✖ 3.5 · a lane launches (120000.5ms)", "✖ failing tests:", "✖ 3.5 · a lane launches (120000.5ms)",
    "results:", "  PASS    packages/library", "  FAIL    packages/agent-pool — 77.8 s (limit 510 s, learned)"));
  const macos = job("verify on macOS", logged("✖ 4.17 · a browser draws (12ms)", "  FAIL    packages/forest-world — 12 s"));
  const verify = job("verify", "", "failure");
  const read = readFailures([ci([windows, macos, verify, job("verify on Linux", "", "success")])], reach);
  assert.deepEqual(read, { outside: true, units: ["packages/agent-pool", "packages/forest-world"], tests: ["3.5 · a lane launches", "4.17 · a browser draws"],
    where: { "3.5 · a lane launches": "packages/agent-pool", "4.17 · a browser draws": "packages/forest-world" }, runs: [{ id: 5, attempt: 1, repo: "storytree-ai/storytree" }], key: "5:1" }, "the follower verify job's red is no failure of its own");
  const two = job("verify on Linux", logged("=== packages/agent-pool ===", "✖ 3.5 · a lane launches (9ms)", "=== packages/forest-world ===", "✖ 4.17 · a browser draws (12ms)",
    "  FAIL    packages/agent-pool — 3 s", "  FAIL    packages/forest-world — 4 s"));
  assert.deepEqual(readFailures([ci([two])], reach).where, { "3.5 · a lane launches": "packages/agent-pool", "4.17 · a browser draws": "packages/forest-world" },
    "a job failing two units places each test under the unit heading it printed under");
  assert.equal(readFailures([ci([windows, job("verify on Linux", logged("  FAIL    packages/library — 3 s"))])], reach).outside, false, "a unit the pull request changes is in reach");
  assert.equal(readFailures([ci([windows, job("verify on Linux", logged("error TS2322: nope"))])], reach).outside, false, "a red job with no FAIL row failed on no test");
  assert.equal(readFailures([ci([job("verify on Linux", logged("  FAIL    guidance — 3 s"))])], reach).outside, false, "a unit outside packages/ and apps/ is no package");
});

test("4.34 · a failed test is placed in its own unit's package: under a single-file heading by that file's package, in the repeat pass by the file its repeat line lists, and left unplaced when the repeat line does not list it", () => {
  const reach = reachOf(["packages/library/src/a.ts"]);
  const where = (...lines) => readFailures([ci([job("verify on Windows 1/2", logged(...lines))])], reach).where;
  assert.deepEqual(where("=== packages/keys ===", "=== packages/forest/src/view/smoke.test.ts ===", "✖ 4.1 · a smoke draws (5ms)"),
    { "4.1 · a smoke draws": "packages/forest" }, "a single-file heading places its test in that file's package, not the earlier package heading");
  assert.deepEqual(where("=== packages/keys ===", "=== apps/desktop/src/renderer/named.test.ts ===", "✖ 2.1 · a surface names (5ms)"),
    { "2.1 · a surface names": "apps/desktop" }, "a file under apps/ is placed in its app");
  const listed = "repeat: 2 new tests, 5 times each: apps/desktop/src/capture/drive.test.ts › 2.68 · a drive that returns, and its result comes back; packages/library/src/a.test.ts › 3.4 · a note is read";
  assert.deepEqual(where("=== packages/keys ===", "  PASS    packages/keys — 1 s", listed, "✖ 2.68 · a drive that returns, and its result comes back (5105ms)", "repeat 1 of 5: FAILED in 53.2 s", "✖ 3.4 · a note is read (3ms)"),
    { "2.68 · a drive that returns, and its result comes back": "apps/desktop", "3.4 · a note is read": "packages/library" },
    "a repeat-pass failure is placed by the package of the file its repeat line lists it under");
  assert.deepEqual(where("=== packages/keys ===", "✖ 1.1 · the unit's own failure (5ms)", "  FAIL    packages/keys — 1 s", listed, "✖ 9.9 · a test the repeat line never listed (4ms)"),
    { "1.1 · the unit's own failure": "packages/keys" }, "a repeat-pass failure the repeat line does not list stays unplaced, though the job failed one unit");
  assert.ok(readFailures([ci([job("verify on Windows 1/2", logged("=== packages/keys ===", "  FAIL    packages/keys — 1 s", listed, "✖ 9.9 · a test the repeat line never listed (4ms)"))])], reach)
    .tests.includes("9.9 · a test the repeat line never listed"), "an unplaced repeat-pass failure is still a failing test");
});

test("4.65 · a unit killed for a hung file reads as that file's failure alone: a file the kill cut short, whose ✖ line has no failed subtest of its own, is no failing test, and a failed subtest's ✖ line is still read", () => {
  const reach = reachOf(["packages/library/src/a.ts"]);
  const hung = "its last reported test ended, and its process sat idle without exiting (a handle left open or an exit that hangs, or a test waiting in a synchronous call that uses no CPU)";
  const midTest = "killed mid-test: packages/cli/src/library-writes.test.ts › 3.13 `new check` writes a quality control check enforcing a principle, and `read` returns it whole; killed mid-test: packages/cli/src/library.test.ts › 3.12 · phrase returns complete JSON records, selections and a continuation without trimming the phrase";
  const why = `failed after 414.1 s (limit 1577 s, learned), killed; packages/cli/src/front-door.test.ts: ${hung}; ${midTest}`;
  const log = (...own) => logged("=== packages/cli ===", "test harness: completed failure", "test harness: completed failure", "test harness: completed failure",
    "✔ 1.34 · the friction family's drain answers (1364.6649ms)",
    "✖ packages\\cli\\src\\front-door.test.ts (214079.605ms)",
    "✔ 1.1 in a project folder, `library search` finds a note written through the library (7885.1023ms)",
    "✖ packages\\cli\\src\\library-writes.test.ts (109134.0474ms)",
    ...own,
    "✖ packages\\cli\\src\\library.test.ts (72773.7154ms)",
    `test harness: packages/cli ${why}`, "results:", `  FAIL    packages/cli — ${why}`);
  const read = readFailures([ci([job("verify on Windows 1/2", log())])], reach);
  assert.deepEqual(read.units, ["packages/cli"]);
  assert.deepEqual(read.tests, ["packages/cli/src/front-door.test.ts"], "only the file the FAIL row names as hung is a failing test, not the files killed beside it");
  assert.deepEqual(read.where, { "packages/cli/src/front-door.test.ts": "packages/cli" }, "the hung file is placed in the unit's package");
  const own = readFailures([ci([job("verify on Windows 1/2", log("✖ 15.3 the command line's status reads the plan (657ms)"))])], reach);
  assert.deepEqual(own.tests, ["packages/cli/src/front-door.test.ts", "15.3 the command line's status reads the plan"], "a failed subtest in the killed unit is still a failing test");
  assert.equal(own.where["15.3 the command line's status reads the plan"], "packages/cli");
  const headless = readFailures([ci([job("verify on Windows 1/2", logged("✖ packages\\cli\\src\\library.test.ts (72773.7154ms)",
    `  FAIL    packages/cli — failed after 9 s, killed; packages/cli/src/front-door.test.ts: ${hung}`))])], reach);
  assert.deepEqual(headless.tests, ["packages/cli/src/front-door.test.ts"], "a cut-short file's ✖ line printed under no heading is dropped through the job's one killed unit");
  const file = "packages/forest/src/view/smoke.test.ts";
  const single = readFailures([ci([job("verify on Windows 1/2", logged(`=== ${file} ===`, "✖ packages\\forest\\src\\view\\smoke.test.ts (5000ms)",
    `  FAIL    ${file} — failed after 9 s, killed; ${file}: ${hung}`, "  FAIL    packages/cli — 3 s"))])], reach);
  assert.deepEqual(single.tests, [file], "a file-level ✖ line under a single-file heading whose FAIL row killed that file is dropped, though two units failed");
});

const VICTIM = "8.5 setup installs the full command beside its hooks; the launcher reads the library and runs doctor";
const CUT_AT_COMMA = "3.11 a list field given to `new` or `edit` as comma-separated ids is written as a list";
const MID_8_5 = `killed mid-test: packages/cli/src/launcher.test.ts › ${VICTIM}`;
const MID_3_11 = `killed mid-test: packages/cli/src/library-writes.test.ts › ${CUT_AT_COMMA}, from any shell`;
const HUNG_FILE = "packages/cli/src/front-door.test.ts";
const cliRed = (listed, ...own) => {
  const why = `failed after 363.6 s (limit 1577 s, learned), killed; ${HUNG_FILE}: its last reported test ended, and its process sat idle without exiting (a handle left open or an exit that hangs, or a test waiting in a synchronous call that uses no CPU); ${listed}`;
  return ["=== packages/cli ===", "✖ packages\\cli\\src\\front-door.test.ts (192591.3253ms)",
    "✔ 16.2 a word pnpm's script shell changed is refused by its place, counting from 1, and its first line; words that arrived as written are not (1.4924ms)",
    `✖ ${VICTIM} (102717.2582ms)`, ...own, `test harness: packages/cli ${why}`, "results:", `  FAIL    packages/cli — ${why}`];
};

test("16.10 · a subtest the FAIL row lists as killed mid-test is no failing test, its whole name matched though it holds a semicolon, whatever the row prints after it", () => {
  const cases = [
    ["as run 47438069370 printed it, another killed test after it", `${MID_8_5}; ${MID_3_11}`, "\r\n"],
    ["at the row's end, after another killed test", `${MID_3_11}; ${MID_8_5}`, "\r\n"],
    ["at the row's end, in a log with bare newlines", MID_8_5, "\n"],
    ["before the skip count", `${MID_8_5}, 51 skipped`, "\r\n"],
    ["before a spared file", `${MID_8_5}; packages/cli/src/library.test.ts: its exit was waited on 3.2 s past its last test, spared because its unit was busy`, "\r\n"],
    ["before the per-test limit part", `${MID_8_5}; timed out at the per-test limit of 120 s (default): packages/cli/src/journey.test.ts › 1.2 · a journey ends`, "\r\n"],
  ];
  for (const [where, listed, ending] of cases) {
    const log = logged(...cliRed(listed)).split("\n").map((line) => `${line}${ending}`).join("");
    const read = readFailures([ci([job("verify on Windows 1/2", log)])], reachOf([]));
    assert.deepEqual(read.tests, [HUNG_FILE], `listed ${where}`);
    assert.deepEqual(read.where, { [HUNG_FILE]: "packages/cli" }, `listed ${where}`);
  }
});

test("16.10 · a failed subtest the FAIL row does not list is still read beside a listed one, though its name starts a listed name, and so is a listed name failing in another unit", () => {
  const unlisted = ["15.3 the command line's status reads the plan", "8.5 setup installs the full command beside its hooks", CUT_AT_COMMA];
  const read = readFailures([ci([job("verify on Windows 1/2", logged("=== packages/library ===", `✖ ${VICTIM} (9ms)`, "  FAIL    packages/library — 3 s",
    ...cliRed(`${MID_8_5}; ${MID_3_11}`, ...unlisted.map((name) => `✖ ${name} (657ms)`))))])], reachOf([]));
  for (const name of unlisted) {
    assert.ok(read.tests.includes(name), `${name} is still a failing test: ${JSON.stringify(read.tests)}`);
    assert.equal(read.where[name], "packages/cli", name);
  }
  assert.ok(read.tests.includes(VICTIM), `the listed name failed in packages/library too: ${JSON.stringify(read.tests)}`);
  assert.equal(read.where[VICTIM], "packages/library");
});

const PASSED_WITH_MARK = "✔ 4.65 · a unit killed for a hung file reads as that file's failure alone: a file the kill cut short, whose ✖ line has no failed subtest of its own, is no failing test, and a failed subtest's ✖ line is still read (0.4427ms)";

test("16.9 · in a plugin's log only a line that starts with the failure mark is a failed test: a passing title or printed output holding the mark is not one, and an indented failure or one behind gh's job and step columns still is", () => {
  const read = (log) => readFailures([ci([job("verify on Linux", log)])], reachOf([]));
  const red = read(logged("=== factory/plugins/micks-agent-runner ===", PASSED_WITH_MARK, "the watcher printed ✖ 9.9 · a quoted line (1ms)", "✖ 3.5 · a lane launches (9ms)", "  FAIL    factory/plugins/micks-agent-runner — 3 s"));
  assert.deepEqual(red.tests, ["3.5 · a lane launches"]);
  assert.deepEqual(red.where, { "3.5 · a lane launches": "factory/plugins/micks-agent-runner" });
  assert.deepEqual(read(logged("    ✖ 3.6 · a nested test fails (4ms)")).tests, ["3.6 · a nested test fails"], "an indented failure");
  assert.deepEqual(read(`verify on Linux\tRun the gate\t${logged("✖ 3.7 · a column test fails (5ms)")}`).tests, ["3.7 · a column test fails"], "a failure behind the job and step columns");
  assert.deepEqual(read(`verify on Linux\tRun the gate\t${logged("the watcher printed ✖ 9.8 · a quoted column line (1ms)")}`).tests, [], "printed output behind the job and step columns");
});

test("16.10 · a unit killed for a hung file reads as that file's failure alone when its log holds a passing test whose title holds the failure mark", () => {
  const unit = "factory/plugins/micks-agent-runner";
  const hung = `${unit}/src/watch.test.mjs`;
  const killed = `killed; ${hung}: its last reported test ended, and its process sat idle without exiting`;
  const read = readFailures([ci([job("verify on Linux", logged(`=== ${unit} ===`, PASSED_WITH_MARK, `  FAIL    ${unit} — failed after 9 s, ${killed}`))])], reachOf([]));
  assert.deepEqual(read.tests, [hung]);
  assert.deepEqual(read.where, { [hung]: unit });
});

test("16.9 · a plugin under factory/plugins/ is a unit of its own: in the pull request's reach when it changes it and outside it when it does not, with its failed tests placed under its package or single-file heading and in the repeat pass", () => {
  const changed = reachOf(["factory/plugins/session-manager/src/run.ts", "factory/plugins/README.md", "packages/library/src/a.ts"]);
  assert.deepEqual([...changed].sort(), ["factory/plugins/session-manager", "packages/library"]);
  const red = job("verify on Linux", logged("  FAIL    factory/plugins/session-manager — 3 s"));
  assert.equal(readFailures([ci([red])], changed).outside, false, "a plugin the pull request changes is in reach");
  const elsewhere = readFailures([ci([red])], reachOf(["packages/library/src/a.ts", "factory/plugins/micks-agent-runner/src/watch.mjs"]));
  assert.deepEqual([elsewhere.outside, elsewhere.units], [true, ["factory/plugins/session-manager"]], "a plugin it does not change is outside its reach, though it changes another");
  const where = (...lines) => readFailures([ci([job("verify on Windows 1/2", logged(...lines))])], reachOf([])).where;
  assert.deepEqual(where("=== factory/plugins/session-manager ===", "✖ 1.1 · a run is started (5ms)", "=== factory/plugins/experiments/src/benches.test.ts ===", "✖ 9.1 · a bench is swept (7ms)",
    "  FAIL    factory/plugins/session-manager — 3 s", "  FAIL    factory/plugins/experiments — 4 s"),
  { "1.1 · a run is started": "factory/plugins/session-manager", "9.1 · a bench is swept": "factory/plugins/experiments" }, "each test is placed in the plugin of its own heading");
  assert.deepEqual(where("=== packages/keys ===", "repeat: 1 new test, 5 times each: factory/plugins/session-manager/src/run.test.ts › 1.4 · the engine is found", "✖ 1.4 · the engine is found (3ms)"),
    { "1.4 · the engine is found": "factory/plugins/session-manager" }, "a repeat-pass failure is placed by the plugin of the file its repeat line lists it under");
});

test("16.9 · the watcher's review brief for a red pull request names a plugin's unit as factory/plugins/<name>", async (t) => {
  const b = await box(t);
  await handOff(b);
  b.looks[41] = flaky({ outside: false, units: ["factory/plugins/session-manager"], tests: ["1.1 · a run is started"] });
  for (let round = 0; round < 3; round++) { await watchOnce(b.options); b.live.clear(); }
  assert.equal(b.reviews.length, 1);
  assert.ok(b.reviews[0].brief.includes("factory/plugins/<name>"), b.reviews[0].brief);
});

const PACKAGES = ["packages/keys", "packages/library", "packages/forest", "apps/desktop", "apps/web"];
const heading = fc.constantFrom(...PACKAGES).chain((pkg) => fc.oneof(
  fc.constant({ pkg, line: `=== ${pkg} ===` }),
  fc.constantFrom("src/a.test.ts", "src/view/b.test.ts", "src/renderer/c.test.ts").map((file) => ({ pkg, line: `=== ${pkg}/${file} ===` })),
));
const logSections = fc.record({
  sections: fc.array(fc.record({ head: heading, failures: fc.integer({ min: 1, max: 3 }), unit: fc.boolean() }), { minLength: 1, maxLength: 5 }),
  repeat: fc.option(fc.record({ first: fc.constantFrom(...PACKAGES), passes: fc.array(fc.record({ pkg: fc.constantFrom(...PACKAGES), listed: fc.boolean() }), { maxLength: 3 }) }), { nil: undefined }),
});

test("4.34 · every failed test in a job log is placed in its own section's package, under a package or single-file heading or in the repeat pass, and a repeat-pass test the repeat line does not list is left unplaced (escape_ac1b6db0b855)", async (t) => {
  await propertyCheck(t, { why: { pattern: "escape_ac1b6db0b855" } }, fc.property(logSections, ({ sections, repeat }) => {
    let next = 0;
    const lines = [], expected = {}, unplaced = [];
    for (const { head, failures, unit } of sections) {
      lines.push(head.line);
      for (let i = 0; i < failures; i += 1) {
        const name = `${next += 1}.1 · a test fails`;
        lines.push(`✖ ${name} (${next}ms)`);
        expected[name] = head.pkg;
      }
      if (unit) lines.push(`  PASS    ${head.pkg} — 1 s`);
    }
    if (repeat) {
      const entries = [], failed = [];
      for (const { pkg, listed } of [{ pkg: repeat.first, listed: true }, ...repeat.passes]) {
        const name = `${next += 1}.1 · a repeat fails`;
        failed.push(`✖ ${name} (${next}ms)`);
        if (listed) {
          entries.push(`${pkg}/src/r${next}.test.ts › ${name}`);
          expected[name] = pkg;
        } else unplaced.push(name);
      }
      lines.push(`repeat: ${entries.length} new tests, 5 times each: ${entries.join("; ")}`, ...failed);
    }
    const read = readFailures([ci([job("verify on Windows 1/2", logged(...lines))])], reachOf([]));
    assert.deepEqual(read.where, expected, `placed by each test's own section: ${lines.join(" | ")}`);
    for (const name of unplaced) assert.ok(read.tests.includes(name), `${name} is still a failing test`);
  }));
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

test("16.11 · after a flake retry, a failed check with no readable failing tests on that head still waits, and a conflict with main starts its fix session, the retry uncounted", async (t) => {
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

test("16.11 · after a flake retry, a merge-queue removal dated before the retry still waits, and one dated after it on that head starts its fix session, the retry uncounted", async (t) => {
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

test("16.13 · after a flake retry that merged main, a security check that finished no later than the retry waits on that head, and one that finished after it starts the security fix session, the retry uncounted", async (t) => {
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

test("16.13 · after a flake retry that reran failed runs, a security check that finished before it waits only when its own run was rerun: one of another run or naming no run, or one that finished after it, starts the security fix session", async (t) => {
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

test("16.13 · after a flake retry, a scan that analysed nothing on that head is rerun with no session while it has reruns left, and once they are spent starts an ordinary fix session, the retry uncounted", async (t) => {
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

test("4.36 · a pull request whose session cap is spent on flakes goes to the owner naming its flaky tests, each queued on or added to the one investigation of that test and none filed as friction, never back on its arc", async (t) => {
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

test("4.39 · a pull request handed over before the project's repository cut-over is never looked up: its number names another pull request now, so it is forgotten, its wait cleared and its claims let go; one handed over after it is watched", async (t) => {
  const b = await box(t);
  await handOff(b, 41, "increment_one");
  b.tick(60_000);
  const flip = new Date(at + 60_000).toISOString();
  await handOff(b, 7, "increment_two");
  b.calls.length = 0;
  const looked = [];
  b.options.look = async (pr) => { looked.push(pr); return { state: "merged", head: "h1" }; };
  b.options.cutover = async () => flip;
  await watchOnce(b.options);
  assert.deepEqual(looked, [7], "only the one handed over at or after the cut-over is looked up");
  assert.deepEqual(b.calls.filter((args) => args.includes("increment_one") || args.includes("41")), [
    ["arc", "increment", "unwait", "increment_one", "--for", "event", "--reason", "PR #41 was handed over before the repository cut-over"],
    ["workspace", "let-go", "41", "--reason", "PR #41 was handed over before the repository cut-over; released by the watcher"],
  ]);
  assert.ok(b.lines.some((line) => /PR #41: handed over before the repository cut-over/.test(line)));
  assert.deepEqual(await readdir(b.dir), [], "both hand-offs are forgotten, the old one unlooked-at");
});

test("4.40 · forget sets every pull request's record aside into a dated folder, so pull request numbers that start again match no old record; nothing is deleted", async (t) => {
  const b = await box(t);
  await handOff(b, 41, "increment_one");
  await handOff(b, 7, "increment_two");
  await writeFile(join(b.dir, "fix-41-1.log"), "kept\n");
  const lines = [];
  assert.equal(await main(["forget"], { dir: b.dir, now: () => at, out: (line) => lines.push(line) }), 0);
  assert.deepEqual(await handedOff(b.dir), [], "no hand-off is read any more");
  const aside = join(b.dir, "before-20261010T120000Z");
  assert.deepEqual((await readdir(aside)).sort(), ["41.json", "7.json"]);
  assert.equal(JSON.parse(await readFile(join(aside, "41.json"), "utf8")).increment, "increment_one");
  assert.ok((await readdir(b.dir)).includes("fix-41-1.log"), "the watcher's other files stay");
  assert.match(lines[0], /set aside 2 hand-offs \(#7, #41\)/);
  assert.deepEqual(await forget({ dir: b.dir }), { prs: [] }, "a second forget finds none");
});

test("4.37 · a review's verdict decides only while the fix sessions are spent: a conflict, which allows one more, gets a fix session instead", async (t) => {
  const b = await box(t);
  await handOff(b);
  b.looks[41] = red;
  for (let round = 0; round < 3; round++) { await watchOnce(b.options); b.live.clear(); }
  await recordVerdict({ dir: b.dir, pr: 41, kind: "flake", summary: "random timing on a loaded runner" });
  b.looks[41] = { ...red, why: "it conflicts with main", conflict: true };
  await watchOnce(b.options);
  assert.equal(b.fixes.length, 3, "the conflict's own fix session, not the review's retry");
});

test("4.41 · a failed code-scanning or secret check is a security red, whatever else failed or conflicts, naming only those checks and no log; any other failure stays an ordinary red", () => {
  const options = { since: minutes(-60), now: at, graceMs: 10 * 60_000 };
  const scan = (name) => ({ ...failed, name, detailsUrl: "https://ci/scan/1" });
  assert.deepEqual(readPull(pull({ checks: [passed, scan("CodeQL")] }), options), { state: "red", head: "h1", why: "CodeQL failed", logs: [], checks: ["CodeQL"], security: ["CodeQL"] });
  assert.deepEqual(readPull(pull({ checks: [scan("Analyze (javascript-typescript)"), failed] }), options).security, ["Analyze (javascript-typescript)"]);
  const conflicting = readPull(pull({ checks: [scan("secret-check")], mergeable: "CONFLICTING" }), options);
  assert.deepEqual(conflicting.security, ["secret-check"]);
  assert.doesNotMatch(JSON.stringify(conflicting), /https?:/);
  assert.equal(readPull(pull({ checks: [passed, { ...scan("CodeQL"), conclusion: "SUCCESS" }, failed] }), options).security, undefined);
  assert.equal(readPull(pull({ checks: [scan("Analyze the logs")] }), options).security, undefined);
});

test("16.13 · the red a failed security check reads as says when the last of those security checks finished, and says nothing when none of them names a time", () => {
  const options = { since: minutes(-60), now: at, graceMs: 10 * 60_000 };
  const check = (name, completedAt = null) => ({ ...failed, name, completedAt });
  const read = readPull(pull({ checks: [check("secret-check", minutes(10)), check("CodeQL", minutes(30)), check("Analyze (javascript-typescript)", minutes(20)), check("Analyze (actions)"), check("verify on Windows", minutes(50))] }), options);
  assert.deepEqual(read.security, ["secret-check", "CodeQL", "Analyze (javascript-typescript)", "Analyze (actions)"]);
  assert.equal(read.failedAt, minutes(30));
  const untimed = readPull(pull({ checks: [check("CodeQL"), check("verify on Windows", minutes(50))] }), options);
  assert.deepEqual(untimed.security, ["CodeQL"]);
  assert.equal("failedAt" in untimed, false);
});

test("4.41 · a code-scanning red starts a fix session that reads its alerts signed in, with no log or alert text in its brief or the watcher's log, and leaves the owner a retro of a friction report, a check queued on the linter arc with its capability prediction and an FYI, with no question", async (t) => {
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
  assert.match(brief, /\bqueue\w*\b[^]{0,200}arc_7605fd815da9/, "the local check for the pattern is queued on the linter arc");
  assert.match(brief, /capability prediction|--capabilities\b/, "the queued check is given its capability prediction");
  assert.match(brief, /fyi new/, "the retro leaves the owner an FYI");
  assert.match(brief, /arc_7605fd815da9[^]{0,200}\brule\s+in\s+storytree's\s+local\s+lint\s+plugin\b/, "the queued check is a rule in storytree's local lint plugin");
  assert.match(brief, /arc_7605fd815da9[^]{0,200}\brun\s+by\s+Oxlint\b/, "the queued check's rule is run by Oxlint");
  assert.match(brief, /fyi new[^]{0,400}\bwhat\s+the\s+alert\s+was\b/, "the FYI names what the alert was");
  assert.match(brief, /fyi new[^]{0,400}\bleaked\b[^]{0,40}\bnothing\b/, "the FYI names what leaked, or that nothing did");
  assert.match(brief, /fyi new[^]{0,400}\bmistake\b/, "the FYI names the mistake behind it");
  assert.match(brief, /fyi new[^]{0,400}(?:\bincrement\b[^.;)]{0,30}\bqueued\b|\bqueued\b[^.;)]{0,30}\bincrement\b)/, "the FYI names the queued increment");
  assert.match(brief, /raise no question/i, "the session is told the retro asks nothing");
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
  const fyiAbout = (text) => text.match(/fyi new[^`]*?--about "([^"]*)"/)?.[1];
  assert.deepEqual([fyiAbout(brief), fyiAbout(theirs.fixes[0].brief)], ["storytree-ai/storytree#41", "storytree-ai/storytree-website#41"], "each FYI command names its pull request with its repository: storytree's own, then the other project's");
});

test("16.8 · the security fix brief has the session's alert FYI name the reason broken, in its `fyi new` command, for a code-scanning red and a secret-check red", async (t) => {
  for (const check of ["CodeQL", "secret-check"]) {
    const b = await box(t);
    await handOff(b);
    b.looks[41] = { state: "red", head: "h1", why: `${check} failed`, logs: [], checks: [check], security: [check] };
    await watchOnce(b.options);
    const command = b.fixes[0].brief.match(/`[^`]*\bfyi new\b[^`]*`/)?.[0];
    assert.ok(command, `the ${check} brief gives no fyi new command`);
    assert.match(command, /\s--reason broken(?=[\s`])/, command);
  }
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

test("4.41 · a release or main run read with its jobs names the security checks that ran and failed, and none when none did or its jobs are unread", () => {
  const one = { id: 3, head_sha: "c2", created_at: minutes(0), updated_at: minutes(5), status: "completed", conclusion: "failure", run_attempt: 1, html_url: "https://ci/run/3" };
  const job = (name, conclusion = "failure", steps = 4) => ({ name, conclusion, steps });
  assert.deepEqual(asRun(one, [job("verify on Linux"), job("secret-check"), job("CodeQL", "failure", 0), job("Analyze (actions)", "success")]).security, ["secret-check"]);
  assert.equal(asRun(one, [job("verify on Linux")]).security, undefined);
  assert.equal(asRun(one).security, undefined);
  assert.equal(asRun(one).repo, "storytree-ai/storytree");
});

test("4.56 · a code-scanning red that analysed nothing is rerun below three attempts, then is a plain red; an open alert, a secret check or a check with no Actions run stays a security red", () => {
  const options = { since: minutes(-60), now: at, graceMs: 10 * 60_000 };
  const analyze = { ...failed, name: "Analyze (c-cpp)", detailsUrl: "https://github.com/storytree-ai/storytree/actions/runs/7/job/70" };
  const scan = readPull(pull({ checks: [passed, analyze] }), options);
  assert.deepEqual(scan.runs, [7], "a code-scanning red names its Actions runs");
  const job = { name: "Analyze (c-cpp)", conclusion: "failure", steps: 4, failed: "Initialize CodeQL" };
  const runs = (attempt, jobs = [job], status = "completed") => [{ id: 7, attempt, status, repo: "storytree-ai/storytree", jobs }];

  const setup = scanSetup(scan, runs(1), undefined);
  assert.equal(setup.state, "red");
  assert.equal(setup.security, undefined, "no security finding");
  assert.deepEqual(setup.runner.runs.map((one) => [one.id, one.attempt]), [[7, 1]]);
  assert.match(setup.why, /Analyze \(c-cpp\) failed before analysing.*Initialize CodeQL/);
  const analysed = [{ ...job, failed: "Perform CodeQL Analysis" }];
  assert.match(scanSetup(scan, runs(2, analysed), 0).runner.why, /no open alert/, "no open alert on the merge ref, whatever step failed");
  assert.deepEqual(scanSetup(scan, runs(1, analysed), undefined), scan, "a failed analysis with its alerts unread stays a security red");
  assert.deepEqual(scanSetup(scan, runs(1), 2), scan, "an open alert stays a security red");

  const spent = scanSetup(scan, runs(3), 0);
  assert.equal(spent.runner, undefined, "three attempts: no rerun");
  assert.equal(spent.security, undefined);
  assert.equal(spent.state, "red");
  assert.match(spent.why, /infrastructure/);
  assert.deepEqual(spent.logs, ["https://github.com/storytree-ai/storytree/actions/runs/7"]);
  assert.deepEqual(scanSetup(scan, runs(1, [job], "in_progress"), 0), { state: "pending", head: "h1" }, "a run still running waits");

  const secret = readPull(pull({ checks: [{ ...analyze, name: "secret-check" }] }), options);
  assert.deepEqual(scanSetup(secret, runs(1, [{ ...job, name: "secret-check" }]), 0), secret);
  const both = readPull(pull({ checks: [analyze, { ...failed, name: "CodeQL", detailsUrl: "https://github.com/storytree-ai/storytree/runs/5" }] }), options);
  assert.equal(both.runs, undefined, "a check naming no Actions run names no runs");
});

test("4.56 · a code-scanning red is read from its runs' jobs, each named by its first failed step, and the open alerts on its merge ref; a secret check or one with no runs is read no further", async () => {
  const scan = { state: "red", head: "h1", why: "Analyze (c-cpp) failed", logs: [], checks: ["Analyze (c-cpp)"], security: ["Analyze (c-cpp)"], runs: [7] };
  const job = jobFields({ id: 70, name: "Analyze (c-cpp)", conclusion: "failure", runner_name: "GitHub Actions 1",
    steps: [{ name: "Set up job", conclusion: "success" }, { name: "Initialize CodeQL", conclusion: "failure" }, { name: "Perform CodeQL Analysis", conclusion: "skipped" }] });
  assert.equal(job.failed, "Initialize CodeQL");
  const asked = [];
  const answers = { "repos/x/y/actions/runs/7": { run_attempt: 1, status: "completed" } };
  const json = async (path) => { asked.push(path); if (path.includes("code-scanning")) throw new Error("HTTP 404"); return answers[path]; };
  const read = await readScan(scan, 41, { json, jobs: async () => [job], api: "repos/x/y", home: "x/y" });
  assert.deepEqual(read.runner.runs, [{ id: 7, attempt: 1, status: "completed", repo: "x/y", jobs: [job] }], "a run that names no repository is the hand-off's");
  assert.match(read.why, /failed at Initialize CodeQL/, "alerts unread: the failed setup step decides");
  assert.ok(asked.includes("repos/x/y/code-scanning/alerts?ref=refs/pull/41/merge&state=open&per_page=1"));
  answers["repos/x/y/actions/runs/7"].repository = { full_name: "x/z" };
  const open = async (path) => (path.includes("code-scanning") ? [{ number: 1 }] : answers[path]);
  assert.deepEqual(await readScan(scan, 41, { json: open, jobs: async () => [job], api: "repos/x/y" }), scan, "an open alert stays a security red");
  const none = async (path) => (path.includes("code-scanning") ? [] : answers[path]);
  assert.equal((await readScan(scan, 41, { json: none, jobs: async () => [], api: "repos/x/y" })).runner.runs[0].repo, "x/z");
  asked.length = 0;
  const secret = { ...scan, checks: ["secret-check"], security: ["secret-check"] };
  assert.equal(await readScan(secret, 41, { json, jobs: async () => [job] }), secret);
  const { runs, ...unrun } = scan;
  assert.equal(await readScan(unrun, 41, { json, jobs: async () => [job] }), unrun);
  assert.deepEqual(asked, [], "nothing read for either");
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

test("4.44 · a hand-over GitHub cannot be asked about names why, a missing shared checkout or gh's own error, never a fork's refusal", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "lane-watch-"));
  t.after(() => removeTemp(dir));
  const file = join(dir, "agent-pool.json"), checkout = join(dir, "no-checkout");
  await writeFile(file, JSON.stringify({ checkout }));
  const lines = [];
  const quiet = { out: (line) => lines.push(line), env: { AGENT_POOL_CONFIG: file, LANES_DIR: join(dir, "lanes") } };
  assert.equal(await main(["hand", "93", "increment_one", "--session", SESSION], quiet), 1);
  assert.equal(await main(["hand", "93", "increment_one", "--session", SESSION], { ...quiet,
    viewOf: async () => { throw Object.assign(new Error("Command failed: gh pr view 93"), { stderr: "HTTP 502: Bad Gateway\n" }); } }), 1);
  assert.equal(lines.length, 2);
  assert.match(lines[0], /^not handed over: GitHub could not be asked about PR #93: the shared checkout .*no-checkout is not on this machine/);
  assert.match(lines[1], /^not handed over: GitHub could not be asked about PR #93: HTTP 502: Bad Gateway/);
  assert.ok(lines.every((line) => !/is not on storytree-ai\/storytree/.test(line)), "neither reads as a fork's pull request");
  assert.deepEqual(await readdir(join(dir, "lanes", "watch")), [], "nothing is handed over");
  assert.equal((await handOver({ pr: 93, increment: "increment_one", session: SESSION, onBox: true, local: async () => 1 })).code, 1,
    "on the box, hand's refusal is the hand-over's");
});

test("30.5 · the watcher starts no new pull request or release fix session while headroom leaves no room, said once with its reading, and starts them, saying so once, when room opens", async (t) => {
  const b = await box(t);
  await handOff(b);
  b.looks[41] = red;
  const releaseFixes = [];
  const readings = [NO_ROOM, NO_ROOM, TWO_ROOM];
  let version = "tree-a", sleeps = 0, reading = readings[0];
  const watching = { ...b.options, loopPidFile: join(b.dir, "watch-loop.pid"), pid: 7, argsOf: async () => "",
    codeVersion: async () => version,
    reading: async () => reading,
    readReleases: async () => ({ release: { tag: "v0.3.1", at: minutes(-600) }, reruns: [],
      alarm: { why: "the last two release attempts both ended failed or cancelled", run: { id: 50, url: "https://ci/run/50" } } }),
    tail: async () => "", raise: async () => "question_r", questionOpen: async () => true,
    startReleaseFix: async (fix) => { releaseFixes.push(fix); return { pid: 3000 + releaseFixes.length, log: "/lanes/release-fix.log" }; },
    sleep: async () => { sleeps++; reading = readings[sleeps]; if (sleeps === 2) version = "tree-b"; } };
  assert.equal(await main(["watch"], watching), RESTART);
  assert.equal(b.fixes.length, 0, "no pull request fix session while the box has no room");
  assert.equal(releaseFixes.length, 0, "and no release fix session");
  const held = b.lines.filter((line) => line.includes(NO_ROOM_TEXT));
  assert.equal(held.length, 1, `the hold is said once, with its reading: ${b.lines.join(" | ")}`);
  assert.match(held[0], /holding back fix sessions/);

  version = "tree-b";
  watching.sleep = async () => { version = "tree-c"; };
  assert.equal(await main(["watch"], watching), RESTART);
  assert.equal(b.fixes.length, 1, "the red pull request's fix session starts once there is room");
  assert.equal(releaseFixes.length, 1, "and the release's");
  const opened = b.lines.filter((line) => line.includes(TWO_ROOM_TEXT));
  assert.equal(opened.length, 1, `room opening is said once, with its reading: ${b.lines.join(" | ")}`);
  assert.match(opened[0], /room open/);
});

test("30.5 · a box whose load and memory cannot be read holds no fix session back", async (t) => {
  const b = await box(t);
  await handOff(b);
  b.looks[41] = red;
  let version = "tree-a";
  const watching = { ...b.options, loopPidFile: join(b.dir, "watch-loop.pid"), pid: 7, argsOf: async () => "", codeVersion: async () => version,
    reading: async () => ({ cores: 16, load1: NaN, load5: NaN, memAvailable: NaN }),
    sleep: async () => { version = "tree-b"; } };
  assert.equal(await main(["watch"], watching), RESTART);
  assert.equal(b.fixes.length, 1, "the red pull request's fix session starts on a box nothing can be read of");
});

test("30.5 · a box reading that throws holds no fix session back and says once that its readings are unread", async (t) => {
  const b = await box(t);
  await handOff(b);
  b.looks[41] = red;
  let version = "tree-a";
  const watching = { ...b.options, loopPidFile: join(b.dir, "watch-loop.pid"), pid: 7, argsOf: async () => "", codeVersion: async () => version,
    reading: async () => { throw new Error("no /proc here"); },
    sleep: async () => { version = "tree-b"; } };
  assert.equal(await main(["watch"], watching), RESTART);
  assert.equal(b.fixes.length, 1, "the red pull request's fix session starts");
  assert.equal(b.lines.filter((line) => /box readings unread \(no \/proc here\)/.test(line)).length, 1);
});

test("30.1 · the watcher's own room is true with no hand pin whatever engines run, and the engines the process table shows bound it under a hand pin, night-max-lanes over the configured sessions", { skip: process.platform === "win32" && "platform:posix: the fake ps is a shell script" }, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "lane-watch-room-"));
  t.after(() => removeTemp(dir));
  const bin = join(dir, "bin");
  await mkdir(bin);
  await writeFile(join(bin, "ps"), "#!/bin/sh\nprintf '  11     1 claude -p one\\n  12     1 claude -p two\\n  13     1 codex exec three\\n'\n");
  await chmod(join(bin, "ps"), 0o755);
  const path = process.env.PATH;
  process.env.PATH = [bin, path].join(delimiter);
  t.after(() => { process.env.PATH = path; });
  const pool = join(dir, "pool.json");
  const roomWith = async (fields, night) => {
    await writeFile(pool, JSON.stringify(fields));
    await rm(join(dir, "night-max-lanes"), { force: true });
    if (night) await writeFile(join(dir, "night-max-lanes"), night);
    return boxDefaults({ home: dir, env: { LANES_DIR: dir, AGENT_POOL_CONFIG: pool } }).room();
  };
  assert.equal(await roomWith({}), true, "no hand pin: three engines running bound nothing");
  assert.equal(await roomWith({ sessions: 4 }), true, "three engines under a pin of four");
  assert.equal(await roomWith({ sessions: 3 }), false, "three engines at a pin of three");
  assert.equal(await roomWith({ sessions: 4 }, "2\n"), false, "night-max-lanes of two overrides the configured four");
  assert.equal(await roomWith({ sessions: 2 }, "5\n"), true, "and of five overrides the configured two");
});

test("4.50 · a hand-over finds which project its increment belongs to: another project the pool names, whose library holds it, with that project's checkout and repository", async () => {
  const website = { name: "storytree-website", checkout: "/srv/web", checks: ["pnpm test", "pnpm build"], review: "Ask a fresh-context subagent to review the diff." };
  const projects = [{ name: "storytree" }, website];
  const holds = { storytree: new Set(["increment_one"]), "/srv/web": new Set(["increment_web"]) };
  const has = async (increment, project) => holds[project?.folder ?? "storytree"].has(increment);
  const repoOf = async (folder) => folder === "/srv/web" ? "storytree-ai/storytree-website" : "storytree-ai/storytree";
  assert.deepEqual(await ownerOf({ increment: "increment_web", projects, home: "/h", has, repoOf }),
    { folder: "/srv/web", home: "/h", name: "storytree-website", repo: "storytree-ai/storytree-website", checks: website.checks, review: website.review },
    "an increment only another project's library holds belongs to that project");
  assert.equal(await ownerOf({ increment: "increment_one", projects, home: "/h", has, repoOf }), undefined, "storytree's own increment needs no routing");
  assert.equal(await ownerOf({ increment: "increment_none", projects, home: "/h", has, repoOf }), undefined, "one no project holds is storytree's, as before");
  assert.equal(await ownerOf({ increment: "increment_web", projects: [{ name: "storytree" }], home: "/h", has, repoOf }), undefined, "a pool serving storytree alone asks nothing");
  assert.equal(homeOf({ env: { STORYTREE_HOME: "/arm/.home" }, home: "/home/m" }), "/arm/.home", "its library is read under the home this process runs under");
  assert.equal(homeOf({ env: {}, home: "/home/m" }), join("/home/m", ".storytree", "0.3"), "else the machine's default");
});

test("4.49 · a hand-over of another project's increment records that project's repository and checkout, and the watcher's merge, close and fix act on them, while storytree's own act as before", async (t) => {
  const web = { folder: "/srv/web", home: "/h", name: "storytree-website", repo: "storytree-ai/storytree-website", checks: ["pnpm test", "pnpm build"], review: "Ask a fresh-context subagent to review the diff." };

  const options = { since: minutes(-60), now: at, graceMs: 0 };
  const theirs = { from: "storytree-ai/storytree-website" };
  assert.equal(readPull(pull({ state: "MERGED", ...theirs }), options).state, "foreign", "storytree's watch never lands the website's pull request");
  assert.equal(readPull(pull({ state: "MERGED", ...theirs }), { ...options, home: web.repo }).state, "merged", "the website's watch lands it");
  assert.equal(readPull(pull({ state: "MERGED" }), { ...options, home: web.repo }).state, "foreign", "and never storytree's");

  const b = await box(t);
  const where = [], viewed = [];
  b.options.storytree = async (args, project) => { b.calls.push(args); where.push(project); return ""; };
  const lines = [];
  const handBox = { dir: b.dir, now: b.options.now, out: (line) => lines.push(line), storytree: b.options.storytree,
    viewOf: async (pr, repo) => { viewed.push(repo); return { ...view(pr), headRepository: { name: repo.split("/")[1] } }; },
    ownerOf: async (increment) => increment === "increment_web" ? web : undefined,
    project: async () => undefined, pidFile: join(b.dir, "pid"), argsOf: async () => "", startWatcher: async () => 1 };
  assert.equal(await main(["hand", "7", "increment_web", "--session", SESSION], handBox), 0, lines.join("\n"));
  assert.deepEqual(viewed, ["storytree-ai/storytree-website"], "its head is asked of its own repository");
  assert.deepEqual((await saved(b, 7)).project, web, "the hand-off records its project and repository");
  assert.deepEqual([b.calls.shift(), where.shift()], [["health", "contracts", "increment_web", "--commit", view(7).headRefOid], web],
    "its final health preflight uses the website pull request's head and library");
  assert.deepEqual(b.calls.map((args, i) => [args.slice(0, 3), where[i]]), [[["arc", "increment", "wait"], web], [["workspace", "hold", "7"], web]],
    "its wait and held claims are written in its own library");
  assert.equal(await main(["hand", "8", "increment_web", "--session", SESSION], { ...handBox, viewOf: async (pr) => view(pr) }), 1,
    "a pull request whose head is on storytree's repository is no website hand-over");
  assert.match(lines.at(-1), /not on storytree-ai\/storytree-website/);

  b.calls.length = 0; where.length = 0;
  const looked = [];
  b.options.look = async (pr, record) => { looked.push(record.project?.repo); return b.looks[pr]; };
  b.looks[7] = { ...red, head: "w1" };
  await watchOnce(b.options);
  assert.deepEqual(looked, ["storytree-ai/storytree-website"], "it is looked up on its own repository");
  const [fix] = b.fixes;
  assert.deepEqual(fix.project, web, "its fix session starts in its project's checkout");
  assert.match(fix.brief, /Work from \/srv\/web/);
  assert.match(fix.brief, /`pnpm test`, `pnpm build`/, "with its project's checks, not storytree's gate");
  assert.doesNotMatch(fix.brief, /pnpm gate|pnpm storytree/);
  assert.ok(fix.brief.includes(`node ${LOCAL_RUNNER}/watch.mjs hand 7 increment_web`), "handed back to this plugin's watcher");
  assert.deepEqual(where, where.map(() => web), "its red and its cleared wait are its own library's");

  b.calls.length = 0; where.length = 0;
  b.live.clear();
  b.looks[7] = { state: "merged", head: "w2" };
  await watchOnce(b.options);
  assert.deepEqual(b.calls.map((args, i) => [args.slice(0, 3), where[i]]), [
    [["arc", "increment", "unwait"], web], [["arc", "increment", "close"], web], [["workspace", "let-go", "7"], web]],
    "its merge closes the increment and lets go of its claims in its own library");
  assert.ok(!(await readdir(b.dir)).includes("7.json"), "and it is forgotten");
});

test("4.49 · another project's hand-off is handed over on its repository, and its review, retries, refusals, give-up and cut-over all act in its own library and checkout", async (t) => {
  const web = { folder: "/srv/web", home: "/h", name: "storytree-website", repo: "storytree-ai/storytree-website", checks: ["pnpm test"] };
  const setUp = async (board = "") => {
    const b = await box(t, { board });
    const where = [];
    b.options.storytree = async (args, project) => { b.calls.push(args); where.push(project); return args[0] === "noticeboard" ? board : ""; };
    await hand({ ...b.options, pr: 7, increment: "increment_web", session: SESSION, branch: "claude/web", project: web, startWatcher: async () => {} });
    b.calls.length = 0; where.length = 0;
    const steps = () => b.calls.map((args, i) => [args.slice(0, 3).join(" "), where[i]?.folder ?? "storytree"]);
    return { b, where, steps };
  };
  const rewrite = async (b, change) => writeFile(join(b.dir, "7.json"), JSON.stringify({ ...(await saved(b, 7)), ...change }));

  const asked = [], over = (await setUp()).b;
  const theirs = async (pr, on) => { asked.push(on); return { ...view(pr), headRepository: { name: on.split("/")[1] } }; };
  const code = await main(["handover", "8", "increment_web"], { onBox: true, session: SESSION, out: () => {}, ownerOf: async () => web, ownViewOf: theirs, viewOf: theirs,
    dir: over.dir, project: async () => undefined, storytree: async () => "", pidFile: join(over.dir, "pid"), argsOf: async () => "", startWatcher: async () => 1 });
  assert.equal(code, 0);
  assert.deepEqual(asked, ["storytree-ai/storytree-website", "storytree-ai/storytree-website"], "its head is asked of its own repository, before and on the box");
  assert.deepEqual((await saved(over, 8)).project, web, "and the box records it as the website's");

  let s = await setUp();
  await rewrite(s.b, { fixes: [{ at: minutes(-30), head: "a" }, { at: minutes(-20), head: "b" }] });
  s.b.looks[7] = { ...red, head: "c" };
  await watchOnce(s.b.options);
  const [review] = s.b.reviews;
  assert.deepEqual(review.project, web);
  assert.match(review.brief, /Work from \/srv\/web\./);
  assert.ok(review.brief.includes(`\`node ${LOCAL_RUNNER}/watch.mjs verdict 7 flake`));
  assert.match(review.brief, /`storytree question new --arc <arc>/);
  assert.doesNotMatch(review.brief, /arc_1a42179de853|pnpm storytree/, "a test elsewhere is queued on its own arc, not storytree's flakes arc");

  s = await setUp();
  const refreshed = [], behind = [];
  s.b.options.refresh = async (pr, head, on) => { refreshed.push(on); };
  s.b.options.behind = async (head, on) => { behind.push(on); return { count: 0, subjects: [] }; };
  s.b.looks[7] = flaky();
  await watchOnce(s.b.options);
  s.b.looks[7] = { ...red, head: "h9" };
  await watchOnce(s.b.options);
  assert.deepEqual([refreshed, behind], [["storytree-ai/storytree-website"], ["storytree-ai/storytree-website"]]);

  s = await setUp(`  - increment increment_web  other-session  fixing it\n`);
  await rewrite(s.b, { fixes: [{ at: minutes(-30), head: "a", refused: true, refusedAt: minutes(-30), holder: "other-session" }] });
  s.b.looks[7] = { ...red, head: "b" };
  await watchOnce(s.b.options);
  assert.equal(s.b.fixes.length, 0, "the holder still holds it");
  assert.deepEqual(s.steps(), [["noticeboard", "/srv/web"]]);

  s = await setUp();
  s.b.tick(4 * 86_400_000);
  s.b.looks[7] = { state: "pending", head: "h1" };
  await watchOnce(s.b.options);
  assert.deepEqual(s.steps(), [["library read increment_web", "/srv/web"], ["arc increment edit", "/srv/web"], ["arc increment unwait", "/srv/web"], ["workspace let-go 7", "/srv/web"]]);

  s = await setUp();
  s.b.options.cutover = async (project) => project?.folder === "/srv/web" ? minutes(60) : undefined;
  await watchOnce(s.b.options);
  assert.deepEqual(s.steps(), [["arc increment unwait", "/srv/web"], ["workspace let-go 7", "/srv/web"]]);

  s = await setUp();
  await rewrite(s.b, { closed: true });
  s.b.looks[7] = { ...red, head: "h2" };
  await watchOnce(s.b.options);
  assert.equal(s.b.fixes.length, 1);
  assert.deepEqual(s.steps(), [["workspace red 7", "/srv/web"]], "no unwait for a closed increment");
});

test("4.51 · a hand-over never takes another repository's pull request number as its increment's: a pull request that is not open, or one named on a repository other than its increment's library's, is refused", async (t) => {
  const web = { folder: "/srv/web", home: "/h", name: "storytree-website", repo: "storytree-ai/storytree-website" };
  const WEB = "storytree-ai/storytree-website";
  const opened = async (pr, asked = HOME) => ({ ...view(pr), state: "OPEN", headRepository: { name: asked.split("/")[1] } });
  const lines = [], sshed = [], written = [], asked = [];
  const away = (more = {}) => ({ onBox: false, session: SESSION, out: (line) => lines.push(line), ownerOf: async () => undefined, holds: async () => true,
    remote: async (args) => { sshed.push(args); return ""; }, here: async (args) => { written.push(args); return ""; },
    ownViewOf: async (pr, repo) => { asked.push(repo); return opened(pr, repo); }, ...more });

  assert.equal(await main(["handover", "5", "increment_site"], away({ ownViewOf: async (pr) => ({ ...view(pr), state: "MERGED" }) })), 1);
  assert.match(lines.at(-1), /not handed over: PR #5 on storytree-ai\/storytree is merged, not open/);
  assert.match(lines.at(-1), /--repo/, "the refusal says how to name another repository");
  assert.deepEqual([sshed, written], [[], []], "neither the box nor the library is asked");

  assert.equal(await main(["handover", "5", "increment_site", "--repo", WEB], away()), 1);
  assert.match(lines.at(-1), /not handed over: increment_site is in storytree's library, whose pull requests are on storytree-ai\/storytree, and PR #5 is on storytree-ai\/storytree-website/);
  assert.deepEqual([sshed, written, asked], [[], [], []]);

  assert.equal(await main(["handover", "8", "increment_web", "--repo", WEB], away({ ownerOf: async () => web })), 0, lines.join("\n"));
  assert.deepEqual(asked, [WEB]);
  assert.deepEqual(sshed.at(-1), ["hand", "8", "increment_web", "--session", SESSION, "--repo", WEB]);
  assert.equal(await main(["handover", "9", "increment_web", "--repo", WEB], away({ holds: async () => false })), 0, lines.join("\n"));
  assert.deepEqual([asked.at(-1), sshed.at(-1).slice(-2)], [WEB, ["--repo", WEB]]);
  const home = await mkdtemp(join(tmpdir(), "lane-watch-holds-"));
  t.after(() => removeTemp(home));
  await writeFile(join(home, "agent-pool.json"), JSON.stringify({ lanes: join(home, "lanes") }));
  const read = [];
  const reading = (found) => ({ home, env: { AGENT_POOL_CONFIG: join(home, "agent-pool.json") }, onBox: false, session: SESSION, out: (line) => lines.push(line),
    remote: async (args) => { sshed.push(args); return ""; }, ownViewOf: async (pr, repo) => opened(pr, repo),
    exec: async (command, args) => { read.push(args); if (found) return { stdout: "The site\n" }; throw new Error("no increment_site"); } });
  assert.equal(await main(["handover", "5", "increment_site", "--repo", WEB], reading(true)), 1);
  assert.match(lines.at(-1), /not handed over: increment_site is in storytree's library/);
  assert.ok(read.some((args) => args.join(" ").includes("library read increment_site")), "it asked storytree's library");
  assert.equal(await main(["handover", "5", "increment_site", "--repo", WEB], reading(false)), 0, lines.join("\n"));

  const b = await box(t);
  const handBox = (more) => ({ dir: b.dir, now: b.options.now, out: (line) => lines.push(line), storytree: b.options.storytree, viewOf: opened,
    ownerOf: async () => undefined, project: async () => undefined, pidFile: join(b.dir, "pid"), argsOf: async () => "", startWatcher: async () => 1, ...more });
  b.calls.length = 0;
  assert.equal(await main(["hand", "5", "increment_site", "--session", SESSION, "--repo", WEB], handBox()), 1);
  assert.match(lines.at(-1), /not handed over: increment_site is in storytree's library/);
  assert.equal(await main(["hand", "5", "increment_site", "--session", SESSION], handBox({ viewOf: async (pr) => ({ ...view(pr), state: "CLOSED" }) })), 1);
  assert.match(lines.at(-1), /PR #5 on storytree-ai\/storytree is closed, not open/);
  assert.deepEqual([b.calls, await readdir(b.dir)], [[], []]);
  assert.equal(await main(["hand", "8", "increment_web", "--session", SESSION, "--repo", WEB], handBox({ ownerOf: async () => web })), 0, lines.join("\n"));

  const waits = `  - event  PR #5 is open and green and handed to the box's watcher through the library by session ${SESSION}, which closes this on its merge or starts a fix session on a red. — increment_site  The site, on arc_a  An arc; check back 2026-10-13\n`;
  const adopt = await box(t);
  adopt.options.storytree = async (args) => { adopt.calls.push(args); return args[1] === "waits" ? waits : ""; };
  await adoptRequests({ ...adopt.options, viewOf: async (pr) => ({ ...view(pr), state: "MERGED" }) });
  assert.deepEqual(await readdir(adopt.dir), [], "a merged pull request is not watched");
  assert.deepEqual(adopt.calls.filter(([, verb]) => verb !== "waits").map((args) => args.slice(0, 3)), [["arc", "increment", "unwait"], ["workspace", "let-go", "5"]]);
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
  assert.deepEqual(started.map(({ args, cwd }) => [args.indexOf(runner), args[args.indexOf(runner) + 1], cwd]),
    [[2, "run", "/srv/shop"], [2, "run", box.repo], [2, "run", box.repo]]);
  const probe = join(dir, "runner-probe.mjs");
  await writeFile(probe, `const { sessionManagement } = await import(${JSON.stringify(pathToFileURL(runner).href)});\nconsole.log(typeof (await sessionManagement()).openActivityLog);\n`);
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

test("4.58 · on Windows the box finds a running session's runner in Windows's process list, by the brief its command line names", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "lane-watch-started-win-"));
  t.after(() => removeTemp(dir));
  await mkdir(join(dir, "watch"));
  const asked = [];
  const brief = (name) => join(dir, "watch", `${name}-brief.md`);
  const listed = [
    { ProcessId: 70, ParentProcessId: 1, CommandLine: `C:\\node.exe C:\\f\\plugins\\micks-agent-runner\\src\\runner.mjs run ${brief("fix-9-1")} log err` },
    { ProcessId: 71, ParentProcessId: 1, CommandLine: `C:\\node.exe C:\\f\\plugins\\micks-agent-runner\\src\\runner.mjs run --name "Fix PR #8, session 1" ${brief("fix-8-1")} log err` },
    { ProcessId: 72, ParentProcessId: 1, CommandLine: null },
  ];
  const box = boxDefaults({ home: dir, env: { LANES_DIR: dir }, platform: "win32", spawn: () => ({ pid: 71, unref() {} }),
    exec: async (command, args) => { asked.push(command); return { stdout: command === "powershell.exe" ? JSON.stringify(listed) : "" }; } });
  const since = new Date(Date.now() - 1000).toISOString();
  await box.startFix({ pr: 8, n: 1, brief: "fix it" });
  assert.deepEqual(await box.startedAs({ name: "fix-8-1", since }), { pid: 71, log: join(dir, "watch", "fix-8-1.log") });
  assert.deepEqual(asked, ["powershell.exe"], "Windows has no ps");
});

test("4.58 · a record write that cannot complete leaves the old record whole, so the restarted watcher still watches its hand-off", async (t) => {
  const b = await box(t);
  await handOff(b);
  const before = await readFile(join(b.dir, "41.json"), "utf8");
  await mkdir(join(b.dir, "41.json.tmp"));
  b.looks[41] = red;
  await assert.rejects(watchOnce(b.options));
  assert.equal(await readFile(join(b.dir, "41.json"), "utf8"), before, "the old record is left whole");
  assert.equal(b.fixes.length, 0, "nothing starts on a start it could not write down");
});

test("4.60 · a check cancelled because a newer run of its concurrency group took its place, and every other cancelled check of that run, is not red; a cancelled check of another run stays red", () => {
  const options = { since: minutes(-60), now: at, graceMs: 10 * 60_000 };
  const cancelled = (name, run, ...messages) => ({ __typename: "CheckRun", name, status: "COMPLETED", conclusion: "CANCELLED",
    detailsUrl: `https://github.com/storytree-ai/storytree/actions/runs/${run}/job/7${run}${name.length}`, annotations: { nodes: messages.map((message) => ({ message })) } });
  const superseded = (group) => `Canceling since a higher priority waiting request for ${group}-refs/pull/41/merge exists`;
  const rehearsal = [cancelled("rehearse / package (Linux)", 5, superseded("release-rehearsal"), "The operation was canceled."),
    cancelled("rehearse / sign-mac", 5), cancelled("publication", 5), cancelled("windows", 6, superseded("staging-desktop"))];
  assert.equal(readPull(pull({ checks: [passed, ...rehearsal] }), options).state, "pending");
  const other = cancelled("verify on Windows", 7, "The operation was canceled.");
  const read = readPull(pull({ checks: [passed, ...rehearsal, other] }), options);
  assert.equal(read.state, "red");
  assert.deepEqual(read.checks, ["verify on Windows"], "only the cancel no newer run explains");
});

test("4.72 · a failed verify or automerge of a run cancelled for a newer run of its concurrency group is not red; it stays red beside a job of that run that really failed, when its run was not superseded, and when it is another run's; ./watch hands those follower jobs as FOLLOWERS, verify and automerge", () => {
  assert.deepEqual(watching.FOLLOWERS, new Set(["verify", "automerge"]), "the follower jobs ./watch hands");
  const options = { since: minutes(-60), now: at, graceMs: 10 * 60_000 };
  const check = (name, run, conclusion, ...messages) => ({ __typename: "CheckRun", name, status: conclusion ? "COMPLETED" : "IN_PROGRESS", conclusion,
    detailsUrl: `https://github.com/storytree-ai/storytree/actions/runs/${run}/job/9${run}${name.length}`, annotations: { nodes: messages.map((message) => ({ message })) } });
  const newer = "Canceling since a higher priority waiting request for CI-refs/pull/2109/merge exists";
  const exit = "Process completed with exit code 1.";
  const old = 51507134702, next = 51509203181;
  const cancelled = [
    check("verify on Windows 3/3", old, "CANCELLED", newer, "The operation was canceled."),
    check("verify on Windows 2/3", old, "CANCELLED", newer, "The operation was canceled."),
    check("verify on Linux 1/2", old, "CANCELLED", newer, "The operation was canceled."),
  ];
  const followers = [check("verify", old, "FAILURE", exit), check("automerge", old, "FAILURE", exit)];
  const rest = [check("verify on Windows 1/3", old, "SUCCESS"), check("verify on Linux 2/2", old, "SUCCESS"), check("verify on Linux 1/2", next, null)];
  const redChecks = (checks) => {
    const read = readPull(pull({ checks }), options);
    return [read.state, read.checks];
  };

  for (const conclusion of ["FAILURE", "TIMED_OUT"]) {
    assert.deepEqual(redChecks([...cancelled, check("installer on Windows", old, conclusion, exit), ...followers, ...rest]),
      ["red", ["installer on Windows", "verify", "automerge"]], `a job of the superseded run that ended ${conclusion} keeps its followers red`);
  }
  const unexplained = cancelled.map((one) => ({ ...one, annotations: { nodes: [{ message: "The operation was canceled." }] } }));
  assert.deepEqual(redChecks([...unexplained, ...followers, ...rest]),
    ["red", ["verify on Windows 3/3", "verify on Windows 2/3", "verify on Linux 1/2", "verify", "automerge"]], "a run no newer run took the place of");

  assert.deepEqual(readPull(pull({ checks: [...cancelled, ...followers, ...rest] }), options), { state: "pending", head: "h1" },
    "only the superseded run's cancels made its followers fail, and the newer run is still going");

  assert.deepEqual(redChecks([...cancelled, ...followers, check("verify", next, "FAILURE", exit)]),
    ["red", ["verify"]], "the newer run's own failed verify stays red");
  assert.deepEqual(redChecks([...cancelled, ...followers, check("lockfile additions", next, "FAILURE", exit)]),
    ["red", ["lockfile additions"]], "another run's real failure does not keep the superseded run's followers red");
});

test("16.17 · the checks of a run that a newer run of the same workflow and event replaced are left out of the watcher's look on GitHub, a security check and the queue put-back's verify included; it stays red for the newer run's own failure, another workflow or event, a newer run that skipped every job, a failed commit status, a check of no workflow run and a list GitHub says is longer than it gave", async () => {
  const LIST = "W_capability_list", CI = "W_ci", CODEQL = "W_codeql";
  const urlOf = (name, workflow, runNumber, event = "pull_request") =>
    `https://github.com/${HOME}/actions/runs/${80_161_700_000 + [LIST, CI, CODEQL].indexOf(workflow) * 100_000 + (event === "push" ? 50_000 : 0) + runNumber}/job/${80_161_700_000 + runNumber}${name.length}`;
  const check = (name, workflow, runNumber, conclusion, { event = "pull_request", completedAt = minutes(-40) } = {}) => ({ __typename: "CheckRun", name,
    status: conclusion ? "COMPLETED" : "IN_PROGRESS", conclusion, completedAt: conclusion ? completedAt : null, detailsUrl: urlOf(name, workflow, runNumber, event),
    annotations: { nodes: [] }, checkSuite: { workflowRun: { event, runNumber, workflow: { id: workflow } } } });
  const ofNoRun = (conclusion, job) => ({ __typename: "CheckRun", name: "pages deploy", status: "COMPLETED", conclusion, completedAt: minutes(-40),
    detailsUrl: `https://pages.example/deploys/${job}`, annotations: { nodes: [] }, checkSuite: { workflowRun: null } });
  const look = (checks, { more = false, removed = [] } = {}) => {
    const raw = { ...pull({ head: "h1617", removed }), commits: { nodes: [{ commit: { statusCheckRollup: { contexts: { pageInfo: { hasNextPage: more }, nodes: checks } } } }] } };
    return lookOnGitHub(1617, { repo: join(tmpdir(), "no-checkout-16.17"), since: minutes(-60), now: () => at, gh: askedGh(raw) });
  };

  const listFailed = check("capability list", LIST, 4909, "FAILURE");
  const listPassed = check("capability list", LIST, 4910, "SUCCESS");
  const replaced = [listFailed, listPassed];
  const cases = {
    "PR 2109: the newer run passed": [replaced],
    "the newer run is still going": [[listFailed, check("capability list", LIST, 4910, null)]],
    "the newer run is listed first": [[listPassed, listFailed]],
    "the replaced run finished after the newer one": [[check("capability list", LIST, 4909, "FAILURE", { completedAt: minutes(-10) }), listPassed]],
    "the run number gains a digit": [[check("capability list", LIST, 999, "FAILURE"), check("capability list", LIST, 1000, "SUCCESS")]],
    "two replaced runs, one timed out": [[check("capability list", LIST, 4907, "TIMED_OUT"), ...replaced]],
    "the newer run skipped only some jobs": [[listFailed, check("report", LIST, 4910, "SKIPPED"), listPassed]],
    "a security check only a replaced run holds": [[check("Analyze (javascript)", CODEQL, 7070, "FAILURE"), check("Analyze (javascript)", CODEQL, 7073, "SUCCESS")]],
    "the queue's put-back reads the newer run's verify": [[check("verify", CI, 7605, "FAILURE", { completedAt: minutes(-30) }), check("verify", CI, 7606, "SUCCESS", { completedAt: minutes(-60) })],
      { removed: [{ createdAt: minutes(-20), reason: "FAILED_CHECKS" }] }],
    "the newer run's own failure": [[listFailed, check("lint", LIST, 4910, "FAILURE")]],
    "the newer run's own failed security check": [[check("Analyze (python)", CODEQL, 7070, "FAILURE"), check("Analyze (javascript)", CODEQL, 7073, "FAILURE")]],
    "the only newer run is of another workflow": [[listFailed, check("verify", CI, 7606, "SUCCESS")]],
    "the only newer run is for another event": [[listFailed, check("capability list", LIST, 4910, "SUCCESS", { event: "push" })]],
    "the newer run skipped every job": [[listFailed, check("capability list", LIST, 4910, "SKIPPED"), check("report", LIST, 4910, "SKIPPED")]],
    "a failed commit status": [[...replaced, { __typename: "StatusContext", context: "deploy/preview", state: "FAILURE", targetUrl: "https://preview.example/1" }]],
    "a failed check of no workflow run": [[...replaced, ofNoRun("FAILURE", 1), ofNoRun("SUCCESS", 2)]],
    "GitHub says the list is longer than it gave": [replaced, { more: true }],
  };

  const read = {};
  for (const [what, [checks, options]] of Object.entries(cases)) {
    const found = await look(checks, options);
    read[what] = found.state !== "red" ? found.state : found.requeue ? `red, put back ${found.requeue}` : found.checks;
  }
  assert.deepEqual(read, {
    "PR 2109: the newer run passed": "pending",
    "the newer run is still going": "pending",
    "the newer run is listed first": "pending",
    "the replaced run finished after the newer one": "pending",
    "the run number gains a digit": "pending",
    "two replaced runs, one timed out": "pending",
    "the newer run skipped only some jobs": "pending",
    "a security check only a replaced run holds": "pending",
    "the queue's put-back reads the newer run's verify": "red, put back PR_41",
    "the newer run's own failure": ["lint"],
    "the newer run's own failed security check": ["Analyze (javascript)"],
    "the only newer run is of another workflow": ["capability list"],
    "the only newer run is for another event": ["capability list"],
    "the newer run skipped every job": ["capability list"],
    "a failed commit status": ["deploy/preview"],
    "a failed check of no workflow run": ["pages deploy"],
    "GitHub says the list is longer than it gave": ["capability list"],
  });
  const rest = await look(cases["the newer run's own failure"][0]);
  assert.deepEqual([rest.why, rest.logs, rest.runs], ["lint failed", [urlOf("lint", LIST, 4910)], [80_161_700_000 + 4910]], "the red reads by the newer run alone");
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

test("20.6 · the watcher's hand started from its command line on the box, from a plain shell whose PATH lacks box/gh and whose gh holds no login, puts box/gh first on its own PATH and the App's credential helper on its git config and reads the pull request with the App's installation token, so it is handed over; for a machine-only pool or off the box its environment is left as it was and the read is refused", { skip: process.platform !== "linux" && "platform:linux: box/gh/gh is the Mint box's bash script" }, async (t) => {
  const token = ["ghs", "20dot6AppInstallati0nT0ken0000000000"].join("_");
  const home = await appHome(t, { cache: { token, expiresAt: new Date(Date.now() + 50 * 60_000).toISOString() } });
  const lanesDir = join(home, "lanes"), checkout = join(home, "checkout"), bin = join(home, "bin");
  await Promise.all([mkdir(lanesDir), mkdir(checkout), mkdir(bin)]);
  await writeFile(join(bin, "gh"), `#!/usr/bin/env bash
if [ "\${GH_TOKEN-}" = ${JSON.stringify(token)} ] && [ "$1 $2 $3 $4 $5" = "pr view 61 -R storytree-ai/storytree" ]; then
  printf '%s\\n' ${JSON.stringify(JSON.stringify(view(61)))}
  exit 0
fi
echo "To get started with GitHub CLI, please run:  gh auth login" >&2
exit 4
`);
  await chmod(join(bin, "gh"), 0o755);
  const pool = (machineOnly) => writeFile(join(home, ".storytree", "agent-pool.json"), JSON.stringify({ machineOnly, lanes: lanesDir, checkout }));
  const plain = { HOME: home, PATH: [bin, dirname(process.execPath), "/usr/bin", "/bin"].join(delimiter) };
  const saved = { ...process.env };
  const become = (target) => {
    for (const name of Object.keys(process.env)) if (!(name in target)) delete process.env[name];
    Object.assign(process.env, target);
  };
  t.after(() => become(saved));
  const lines = [], calls = [];
  const handBox = { home, now: () => at, out: (line) => lines.push(line), storytree: async (args) => { calls.push(args); return ""; },
    ownerOf: async () => undefined, project: async () => undefined, argsOf: async () => "", startWatcher: async () => 1 };
  const handIt = () => main(["hand", "61", "increment_a", "--session", SESSION], handBox);

  for (const [what, machineOnly, onBox] of [["a machine-only pool on the box", true, true], ["a shared pool off the box", false, false]]) {
    await pool(machineOnly);
    if (onBox) await writeFile(join(lanesDir, "run-lane.sh"), "");
    else await rm(join(lanesDir, "run-lane.sh"), { force: true });
    become({ ...plain });
    lines.length = 0;
    assert.equal(await handIt(), 1, `${what}: ${lines.join("\n")}`);
    assert.deepEqual({ ...process.env }, plain, `${what}: the watcher keeps its own environment`);
    assert.match(lines[0], /^not handed over: GitHub could not be asked about PR #61: To get started with GitHub CLI/, what);
  }

  await pool(false);
  await writeFile(join(lanesDir, "run-lane.sh"), "");
  become({ ...plain });
  lines.length = 0;
  assert.equal(await handIt(), 0, lines.join("\n"));
  assert.equal(lines[0], `PR #61 handed to the watcher (${join(lanesDir, "watch", "61.json")}); increment_a waits on it until it merges.`);
  assert.deepEqual(calls.at(-1), ["workspace", "hold", "61", "--holder", SESSION, "--branch", "claude/pr-61", "--increment", "increment_a"]);
  assert.equal(process.env.PATH, [GH_WRAPPER, ...plain.PATH.split(delimiter)].join(delimiter), "the watcher's own gh calls go through the wrapper");
  assert.deepEqual([process.env.GIT_CONFIG_COUNT, process.env.GIT_CONFIG_KEY_0, process.env.GIT_CONFIG_VALUE_0, process.env.GIT_CONFIG_KEY_1],
    ["2", "credential.https://github.com.helper", "", "credential.https://github.com.helper"]);
  assert.ok(process.env.GIT_CONFIG_VALUE_1.startsWith("!") && process.env.GIT_CONFIG_VALUE_1.endsWith(" git-credential"), process.env.GIT_CONFIG_VALUE_1);
  assert.equal(process.env.HOME, home);
});

const claim = (extra) => ({ session: "pull-request-41", holder: "live", since: minutes(-30), ...extra });
const blocking = (extra = {}) => ({
  arcs: [{ id: "arc_a", state: "active" }, { id: "arc_p", state: "parked" }],
  increments: [
    { id: "increment_one", arc: "arc_a", arcState: "active", status: "proposal", capabilities: ["capability_x"] },
    { id: "i_listed", arc: "arc_a", arcState: "active", status: "proposal", capabilities: ["capability_x"] },
    { id: "i_waiting", arc: "arc_a", arcState: "active", status: "proposal", capabilities: [] },
    { id: "i_refused", arc: "arc_a", arcState: "active", status: "proposal", capabilities: [] },
    { id: "i_other", arc: "arc_a", arcState: "active", status: "proposal", capabilities: ["capability_y"] },
    { id: "i_parked", arc: "arc_p", arcState: "parked", status: "proposal", capabilities: ["capability_x"] },
    { id: "i_closed", arc: "arc_a", arcState: "active", status: "closed", capabilities: ["capability_x"] },
  ],
  holds: { waits: { i_waiting: [{ on: "capability_x" }] }, heldOn: {} },
  claims: [claim({ capability: "capability_x" }), claim({ increment: "increment_one" }), claim({ capability: "capability_y", session: "someone-else" }), claim({ capability: "capability_z", holder: "gone" })],
  refusals: [{ capability: "capability_x", under: "i_refused", holder: "pull-request-41" }],
  ...extra,
});

test("35.2 · a claim held for a pull request holds back the open increments on active arcs that list its capability, wait on it or were refused it, never its own increment, a closed one, one on a parked arc, or what another session or a gone claim holds", () => {
  const held = watching.blockedBy(blocking(), "pull-request-41");
  assert.deepEqual(held.map((one) => one.capability), ["capability_x"]);
  assert.deepEqual([...held[0].waiters].sort(), ["i_listed", "i_refused", "i_waiting"]);
  assert.deepEqual(watching.blockedBy(blocking({ claims: [] }), "pull-request-41"), []);
});

const hotSurvey = () => {
  const waiting = (id) => ({ id, arc: "arc_a", arcState: "active", status: "proposal", capabilities: ["capability_x"] });
  return { arcs: [{ id: "arc_a", state: "active" }], increments: [waiting("increment_one"), waiting("w_a"), waiting("w_b"), waiting("w_c")], holds: { waits: {}, heldOn: {}, waitsFor: {} },
    claims: [claim({ capability: "capability_x", under: "increment_one", since: minutes(-7 * 60) })], refusals: [] };
};

test("34.1 · a look runs the claim hotspot wake with no hand-off watched, keeping its spells in hotspots.json in the watcher's folder: one wake for a spell, none at the next look", async (t) => {
  const b = await box(t);
  const wakes = [], asked = [];
  let surveys = 0;
  b.options.survey = async () => { surveys += 1; return hotSurvey(); };
  b.options.wake = async (wake) => { wakes.push(wake); };
  b.options.holdStarts = async (candidates) => { asked.push(candidates.map((one) => one.id)); return candidates.map(() => minutes(-7 * 60)); };
  await watchOnce(b.options);
  assert.equal(wakes.length, 1, b.lines.join("\n"));
  assert.ok(wakes[0].reason.startsWith("Claim hotspot: "), wakes[0].reason);
  assert.deepEqual(asked, [["capability_x"]]);
  assert.equal(Object.keys(JSON.parse(await readFile(join(b.dir, "hotspots.json"), "utf8"))).length, 1, "the spell was not kept in hotspots.json");
  await watchOnce(b.options);
  assert.equal(wakes.length, 1, "a spell still going woke the manager again");
  assert.equal(surveys, 2);
});

test("34.1 · a look with a red hand-off watched reads the plan once for the red-hold wake and the claim hotspot wake together", async (t) => {
  const b = await box(t);
  await handOff(b);
  b.tick(30 * 3_600_000);
  b.looks[41] = red;
  const wakes = [];
  let surveys = 0;
  b.options.survey = async () => { surveys += 1; return hotSurvey(); };
  b.options.wake = async (wake) => { wakes.push(wake); };
  b.options.holdStarts = async (candidates) => candidates.map(() => minutes(-7 * 60));
  await watchOnce(b.options);
  assert.equal(surveys, 1, "the plan was read more than once in a look");
  assert.deepEqual(wakes.map((wake) => wake.reason.split(" ").slice(0, 2).join(" ")).sort(), ["Claim hotspot:", "PR #41"], wakes.map((wake) => wake.reason).join("\n"));
});

test("34.1 · a look with a hand-off watched and not red wakes nothing for the pull request's claim, whatever it holds back", async (t) => {
  const b = await box(t);
  await handOff(b);
  b.looks[41] = { state: "pending", head: "h1" };
  const wakes = [];
  b.options.survey = async () => blocking();
  b.options.wake = async (wake) => { wakes.push(wake); };
  await watchOnce(b.options);
  await watchOnce(b.options);
  assert.deepEqual(wakes, [], wakes.map((wake) => wake.reason).join("\n"));
  assert.equal((await saved(b)).blocking, undefined);
});

test("34.1 · without holdStarts a look runs no claim hotspot wake and writes no hotspots.json", async (t) => {
  const b = await box(t);
  const wakes = [];
  b.options.survey = async () => hotSurvey();
  b.options.wake = async (wake) => { wakes.push(wake); };
  await watchOnce(b.options);
  assert.deepEqual(wakes, []);
  assert.ok(!(await readdir(b.dir)).includes("hotspots.json"));
});

const oldHold = () => ({ arcs: [{ id: "arc_a", state: "active" }], increments: [], holds: { waits: {}, heldOn: {}, waitsFor: {} },
  claims: [claim({ session: "lane-old", increment: "increment_old", since: minutes(-30 * 60) }), claim({ session: "pull-request-77", increment: "increment_pr", since: minutes(-30 * 60) })], refusals: [] });

test("35.1 · a look wakes the session manager for a live session holding a claim past 24 h, not a pull request's, keeping its spell in limits.json in the watcher's folder: one wake, none at the next look", async (t) => {
  const b = await box(t);
  const wakes = [];
  b.options.survey = async () => oldHold();
  b.options.wake = async (wake) => { wakes.push(wake); };
  await watchOnce(b.options);
  assert.deepEqual(wakes.map((wake) => wake.holder), ["lane-old"], b.lines.join("\n"));
  assert.ok(wakes[0].reason.includes("increment_old"), wakes[0].reason);
  const spells = JSON.parse(await readFile(join(b.dir, "limits.json"), "utf8"));
  assert.equal(Object.keys(spells).filter((key) => key.includes("lane-old")).length, 1);
  assert.ok(!Object.keys(spells).some((key) => key.includes("pull-request-77")));
  await watchOnce(b.options);
  assert.equal(wakes.length, 1, "a spell still going woke the manager again");
});

test("35.2 · a look wakes the session manager once for a red hand-off handed over more than 24 h ago whose claim holds back work, and saves the hold on its record", async (t) => {
  const b = await box(t);
  await handOff(b);
  b.tick(30 * 3_600_000);
  b.looks[41] = red;
  const wakes = [];
  b.options.survey = async () => blocking();
  b.options.wake = async (wake) => { wakes.push(wake); };
  const aged = () => wakes.filter((wake) => wake.pr === 41 && /\b30 ?(h|hours?)\b/.test(wake.reason));
  await watchOnce(b.options);
  assert.equal(aged().length, 1, wakes.map((wake) => wake.reason).join("\n"));
  assert.equal(aged()[0].pr, 41);
  assert.ok(aged()[0].reason.includes("i_listed"), aged()[0].reason);
  assert.equal(typeof (await saved(b)).redHold?.since, "string");
  b.looks[41] = { state: "pending", head: "h2" };
  await watchOnce(b.options);
  b.looks[41] = { ...red, head: "h3" };
  await watchOnce(b.options);
  assert.equal(aged().length, 1, "a hold woke the manager again");
});

test("35.2 · a look with the hand-off red but handed over within 24 h wakes no red-hold wake and saves no hold", async (t) => {
  const b = await box(t);
  await handOff(b);
  b.tick(23 * 3_600_000);
  b.looks[41] = red;
  const wakes = [];
  b.options.survey = async () => blocking();
  b.options.wake = async (wake) => { wakes.push(wake); };
  await watchOnce(b.options);
  assert.equal(wakes.filter((wake) => wake.pr === 41 && /\b\d+ ?(h|hours?)\b/.test(wake.reason)).length, 0, wakes.map((wake) => wake.reason).join("\n"));
  assert.equal((await saved(b)).redHold, undefined);
});

test("33.2 · a wake is written down first and starts a woken run only while the box's headroom is above its reserve", async () => {
  const steps = [];
  const record = (wake) => steps.push(["record", wake]);
  const start = async () => { steps.push(["start"]); };
  const wake = { reason: "PR #41 holds capability_x; waiting: i_listed", at: minutes(0) };
  const above = await watching.wakeManager({ ...wake, record, start, headroom: async () => { steps.push(["headroom"]); return true; } });
  assert.equal(above, "started");
  assert.deepEqual(steps, [["record", wake], ["headroom"], ["start"]]);
  steps.length = 0;
  const below = await watching.wakeManager({ ...wake, record, start, headroom: async () => { steps.push(["headroom"]); return false; } });
  assert.equal(below, "written");
  assert.deepEqual(steps, [["record", wake], ["headroom"]], "a run was started below the reserve, or the wake was not written down");
});

test("33.2 · a watch loop on a folder other than the box's own neither reads the plan nor wakes the box's session manager, unless it brings its own survey, wake and hold starts", async (t) => {
  const b = await box(t);
  await handOff(b);
  b.looks[41] = { state: "pending", head: "h1" };
  const home = await mkdtemp(join(tmpdir(), "lane-watch-box-"));
  t.after(() => removeTemp(home));
  await mkdir(join(home, ".storytree"), { recursive: true });
  await writeFile(join(home, ".storytree", "agent-pool.json"), JSON.stringify({ lanes: "~/lanes" }));
  await mkdir(join(home, "lanes"), { recursive: true });
  const noLibrary = await mkdtemp(join(tmpdir(), "lane-watch-nolibrary-"));
  t.after(() => removeTemp(noLibrary));
  const was = process.env.STORYTREE_HOME;
  process.env.STORYTREE_HOME = noLibrary;
  t.after(() => { if (was === undefined) delete process.env.STORYTREE_HOME; else process.env.STORYTREE_HOME = was; });
  let version = "tree-a";
  const watching = { ...b.options, home, loopPidFile: join(b.dir, "watch-loop.pid"), pid: 7, argsOf: async () => "", codeVersion: async () => version, sleep: async () => { version = "tree-b"; } };
  assert.equal(await main(["watch"], watching), RESTART);
  assert.doesNotMatch(b.lines.join("\n"), /survey|manager|woken/, "the box's own survey or wake ran for another folder's loop");
  assert.deepEqual(await readdir(join(home, "lanes")), [], "a wake was written into the box's lanes folder");

  version = "tree-a";
  const wakes = [];
  const own = { survey: async () => hotSurvey(), wake: async (wake) => { wakes.push(wake); }, holdStarts: async (candidates) => candidates.map(() => minutes(-7 * 60)) };
  assert.equal(await main(["watch"], { ...watching, ...own }), RESTART);
  assert.equal(wakes.filter((wake) => wake.reason.startsWith("Claim hotspot: ")).length, 1, "a loop that brought its own survey had it turned off");
});

test("35.2 · the red-hold wake names the repository of each hand-off's pull request: its project's, else storytree's own", async (t) => {
  const b = await box(t);
  await handOff(b);
  await hand({ ...b.options, pr: 42, increment: "increment_two", session: SESSION, project: { repo: "acme/shop", folder: "/srv/shop" }, startWatcher: async () => {} });
  b.tick(30 * 3_600_000);
  b.looks[41] = red;
  b.looks[42] = red;
  const increment = (id, capabilities) => ({ id, arc: "arc_a", arcState: "active", status: "proposal", capabilities });
  const held = [claim({ capability: "capability_x" }), claim({ capability: "capability_y", session: "pull-request-42" })];
  const wakes = [];
  b.options.survey = async () => ({ arcs: [{ id: "arc_a", state: "active" }], increments: [increment("increment_one", []), increment("increment_two", []), increment("i_x", ["capability_x"]), increment("i_y", ["capability_y"])],
    holds: { waits: {}, heldOn: {} }, claims: held, refusals: [] });
  b.options.wake = async (wake) => { wakes.push(wake); };
  await watchOnce(b.options);
  wakes.splice(0, wakes.length, ...wakes.filter((wake) => /has been red and held/.test(wake.reason)));
  assert.equal(wakes.length, 2, wakes.map((wake) => wake.reason).join("\n"));
  assert.ok(wakes.find((wake) => wake.pr === 41).reason.startsWith(`PR #41 on ${HOME} `), wakes.map((wake) => wake.reason).join("\n"));
  assert.ok(wakes.find((wake) => wake.pr === 42).reason.startsWith("PR #42 on acme/shop "), wakes.map((wake) => wake.reason).join("\n"));
});

const REDTEST = "3.3 · the hook refuses an edit outside the claimed capability";
const redOn = (...tests) => ({ ...red, failures: { units: ["hooks"], tests, where: {}, key: tests.join("|"), outside: false, runs: [] } });

test("36.5 · a look that reads the pull request red on named tests keeps them on its record with the time, a later look that reads it not red clears them, and a red with none named keeps none", async (t) => {
  const b = await box(t);
  await handOff(b);
  b.looks[41] = redOn(REDTEST, "4.1 · another");
  await watchOnce(b.options);
  const kept = (await saved(b)).red;
  assert.deepEqual(kept.tests, [REDTEST, "4.1 · another"], b.lines.join("\n"));
  assert.ok(!Number.isNaN(Date.parse(kept.at)), kept.at);
  b.looks[41] = { state: "pending", head: "h1" };
  await watchOnce(b.options);
  assert.equal((await saved(b)).red, undefined, "a pull request no longer red kept its red tests");
  b.looks[41] = { ...red, failures: undefined };
  await watchOnce(b.options);
  assert.equal((await saved(b)).red, undefined);
});

test("36.5 · a look whose survey has a marked fix for a test the pull request is red on, held back by the pull request's claim, runs one storytree workspace hop for it in the pull request's project; a pull request not red hops nothing", async (t) => {
  const b = await box(t);
  await handOff(b);
  const found = () => ({
    arcs: [{ id: "arc_a", state: "active" }],
    increments: [
      { id: "increment_one", arc: "arc_a", arcState: "active", status: "proposal", capabilities: ["capability_x"] },
      { id: "increment_fix", arc: "arc_a", arcState: "active", status: "proposal", capabilities: ["capability_x"], fixesTest: REDTEST },
    ],
    holds: { waits: {}, heldOn: {} }, claims: [claim({ capability: "capability_x" })], refusals: [],
  });
  b.options.survey = async () => found();
  b.options.wake = async () => {};
  b.looks[41] = { state: "pending", head: "h1" };
  await watchOnce(b.options);
  assert.deepEqual(b.calls.filter((args) => args[1] === "hop"), [], "a pull request that is not red was hopped");
  b.looks[41] = redOn(REDTEST);
  await watchOnce(b.options);
  const hops = b.calls.filter((args) => args[0] === "workspace" && args[1] === "hop");
  assert.equal(hops.length, 1, b.lines.join("\n"));
  assert.deepEqual(hops[0].slice(0, 10), ["workspace", "hop", "41", "--capability", "capability_x", "--fix", "increment_fix", "--test", REDTEST, "--reason"]);
  assert.equal(hops[0].length, 11);
  assert.notEqual(hops[0][10], "");
});

test("4.63 · a red job whose log GitHub does not have (HTTP 404 on the pull request's run, HTTP 410 on the merge queue's) reads as an empty log, so the watcher still reads the other red job's failing tests for the pull request's red and for its queue red", async () => {
  const api = `repos/${HOME}`;
  const removal = { createdAt: minutes(-30), reason: "FAILED_CHECKS", beforeCommit: { oid: "q963", parents: { nodes: [{ oid: "main963" }, { oid: "h1" }] } } };
  const checks = [{ ...failed, name: "verify on Linux", detailsUrl: `https://github.com/${HOME}/actions/runs/96310/job/963101` }];
  const redJobs = (linux, windows) => ({ jobs: [
    { id: linux, name: "verify on Linux", conclusion: "failure", steps: [{ name: "test", conclusion: "failure" }], runner_name: "linux-1" },
    { id: windows, name: "verify on Windows", conclusion: "failure", steps: [{ name: "test", conclusion: "failure" }], runner_name: "windows-1" },
  ] });
  const routes = {
    [`${api}/actions/runs/96310`]: { id: 96310, run_attempt: 1, status: "completed", repository: { full_name: HOME } },
    [`${api}/actions/runs/96310/jobs?filter=latest&per_page=100`]: redJobs(963101, 963102),
    [`${api}/actions/jobs/963102/logs`]: logged("=== packages/agent-pool ===", "✖ 4.2 · a watcher test fails (9ms)", "  FAIL    packages/agent-pool — 3 s"),
    [`${api}/commits/q963/check-runs?per_page=100`]: { check_runs: [
      { name: "verify on Linux", conclusion: "failure", details_url: `https://github.com/${HOME}/actions/runs/96320/job/963201` },
      { name: "verify on Windows", conclusion: "failure", details_url: `https://github.com/${HOME}/actions/runs/96320/job/963202` },
    ] },
    [`${api}/actions/runs/96320`]: { id: 96320, run_attempt: 1, status: "completed", repository: { full_name: HOME } },
    [`${api}/actions/runs/96320/jobs?filter=latest&per_page=100`]: redJobs(963201, 963202),
    [`${api}/actions/jobs/963202/logs`]: logged("=== packages/library ===", "✖ 4.1 · a queue test fails (7ms)", "  FAIL    packages/library — 2 s"),
  };
  const missing = { [`${api}/actions/jobs/963101/logs`]: "HTTP 404: Not Found", [`${api}/actions/jobs/963201/logs`]: "HTTP 410: Gone" };
  const gh = async (args) => {
    if (args[1] === "graphql") return { stdout: JSON.stringify({ data: { repository: { pullRequest: pull({ checks, removed: [removal] }) } } }), stderr: "" };
    if (args[0] === "run") return { stdout: "", stderr: "" };
    if (args[1] === "--paginate") return { stdout: "packages/agent-pool/src/watch.mjs\n", stderr: "" };
    const path = args[1];
    if (path in missing) throw Object.assign(new Error(`Command failed: gh api ${path}`), { code: 1, stderr: `gh: ${missing[path]} (${path})` });
    if (!(path in routes)) throw new Error(`no route ${args.join(" ")}`);
    return { stdout: typeof routes[path] === "string" ? routes[path] : JSON.stringify(routes[path]), stderr: "" };
  };

  const look = await lookOnGitHub(41, { repo: join(tmpdir(), "no-checkout-4-63"), since: minutes(-60), now: () => at, gh });

  assert.equal(look.state, "red");
  assert.deepEqual(look.failures?.tests, ["4.2 · a watcher test fails"], "the pull request's other red job's failing test is read past the job whose log is not found");
  assert.deepEqual(look.queueReds?.map(({ commit, tests }) => ({ commit, tests })), [{ commit: "q963", tests: ["4.1 · a queue test fails"] }],
    "the queue red's other red job's failing test is read past the job whose log is gone");
});

test("4.63 · a job log GitHub refuses for any other reason (HTTP 502) is not read as empty: neither the pull request's red nor its queue red names a failing test", async () => {
  const api = `repos/${HOME}`;
  const removal = { createdAt: minutes(-30), reason: "FAILED_CHECKS", beforeCommit: { oid: "q964", parents: { nodes: [{ oid: "main964" }, { oid: "h9" }] } } };
  const checks = [{ ...failed, name: "verify on Linux", detailsUrl: `https://github.com/${HOME}/actions/runs/96410/job/964101` }];
  const redJobs = (linux, windows) => ({ jobs: [
    { id: linux, name: "verify on Linux", conclusion: "failure", steps: [{ name: "test", conclusion: "failure" }], runner_name: "linux-1" },
    { id: windows, name: "verify on Windows", conclusion: "failure", steps: [{ name: "test", conclusion: "failure" }], runner_name: "windows-1" },
  ] });
  const routes = {
    [`${api}/actions/runs/96410`]: { id: 96410, run_attempt: 1, status: "completed", repository: { full_name: HOME } },
    [`${api}/actions/runs/96410/jobs?filter=latest&per_page=100`]: redJobs(964101, 964102),
    [`${api}/actions/jobs/964102/logs`]: logged("=== packages/agent-pool ===", "✖ 4.2 · a watcher test fails (9ms)", "  FAIL    packages/agent-pool — 3 s"),
    [`${api}/commits/q964/check-runs?per_page=100`]: { check_runs: [
      { name: "verify on Linux", conclusion: "failure", details_url: `https://github.com/${HOME}/actions/runs/96420/job/964201` },
    ] },
    [`${api}/actions/runs/96420`]: { id: 96420, run_attempt: 1, status: "completed", repository: { full_name: HOME } },
    [`${api}/actions/runs/96420/jobs?filter=latest&per_page=100`]: redJobs(964201, 964202),
    [`${api}/actions/jobs/964202/logs`]: logged("=== packages/library ===", "✖ 4.1 · a queue test fails (7ms)", "  FAIL    packages/library — 2 s"),
  };
  const refused = [`${api}/actions/jobs/964101/logs`, `${api}/actions/jobs/964201/logs`];
  const gh = async (args) => {
    if (args[1] === "graphql") return { stdout: JSON.stringify({ data: { repository: { pullRequest: pull({ head: "h9", checks, removed: [removal] }) } } }), stderr: "" };
    if (args[0] === "run") return { stdout: "", stderr: "" };
    if (args[1] === "--paginate") return { stdout: "packages/agent-pool/src/watch.mjs\n", stderr: "" };
    const path = args[1];
    if (refused.includes(path)) throw Object.assign(new Error(`Command failed: gh api ${path}`), { code: 1, stderr: `gh: HTTP 502: Bad Gateway (${path})` });
    if (!(path in routes)) throw new Error(`no route ${args.join(" ")}`);
    return { stdout: typeof routes[path] === "string" ? routes[path] : JSON.stringify(routes[path]), stderr: "" };
  };

  const look = await lookOnGitHub(42, { repo: join(tmpdir(), "no-checkout-4-63-502"), since: minutes(-60), now: () => at, gh });

  assert.deepEqual({ state: look.state, failures: look.failures, queue: look.queueReds?.map(({ commit, tests }) => ({ commit, tests })) },
    { state: "red", failures: undefined, queue: [{ commit: "q964", tests: [] }] });
});

const verifiedAt = (minute, extra = {}) => ({ ...passed, completedAt: minutes(minute), ...extra });
const ejectedAt = (minute, reason = "failed_checks") => ({ createdAt: minutes(minute), reason });
const failingTests = { ...red, failures: { outside: true, units: ["packages/forest-world"], tests: ["4.17 · a browser draws"], runs: [{ id: 5, attempt: 1, repo: "storytree-ai/storytree" }], key: "5:1" } };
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

test("16.12 · the red a merge-queue removal for failed checks reads as carries the pull request's id to put it back when its latest verify passed and no other failed-checks removal came since that verify finished", () => {
  const options = { since: minutes(-60), now: at, graceMs: 10 * 60_000 };
  const read = (checks, removed) => readPull(pull({ checks, removed }), options);
  assert.deepEqual(read([verifiedAt(-60)], [ejectedAt(-20)]),
    { state: "red", head: "h1", why: "the merge queue removed it (failed_checks) and did not take it back", logs: [], checks: [], removedAt: minutes(-20), requeue: "PR_41" });
  const twice = [ejectedAt(-50), ejectedAt(-20, "FAILED_CHECKS")];
  assert.equal(read([verifiedAt(-30)], twice).requeue, "PR_41", "a removal before verify finished does not count");
  assert.equal(read([verifiedAt(-15)], [ejectedAt(-20)]).requeue, "PR_41", "a verify that passed again after the only removal still allows the put-back");
  assert.equal(read([verifiedAt(-60), verifiedAt(-30)], twice).requeue, "PR_41", "the latest verify, listed last, decides");
  assert.equal(read([verifiedAt(-30), verifiedAt(-60)], twice).requeue, "PR_41", "the latest verify, listed first, decides");
  assert.equal(read([verifiedAt(-60)], [ejectedAt(-40, "merge_conflict"), ejectedAt(-20)]).requeue, "PR_41", "a removal for another reason does not count");
  assert.deepEqual(read([verifiedAt(-60)], [ejectedAt(-10)]), { state: "pending", head: "h1" }, "ten minutes old: the Requeue workflow's");
});

test("16.12 · a removal's red carries no put-back for a draft or held pull request, no passed latest verify, a conflict with main, a second removal since verify, or a branch_protection_failure", () => {
  const options = { since: minutes(-60), now: at, graceMs: 10 * 60_000 };
  const green = { checks: [verifiedAt(-60)], removed: [ejectedAt(-20)] };
  const read = (change = {}) => readPull(pull({ ...green, ...change }), options);
  assert.equal(read().requeue, "PR_41", "the control: nothing stands against this one");
  const skipped = verifiedAt(-30, { conclusion: "SKIPPED" });
  for (const [what, change] of Object.entries({
    "a draft": { draft: true },
    "the hold label": { labels: ["hold"] },
    "no verify": { checks: [verifiedAt(-60, { name: "verify on Windows" })] },
    "the latest verify skipped": { checks: [verifiedAt(-60), skipped] },
    "the latest verify skipped, listed first": { checks: [skipped, verifiedAt(-60)] },
    "a conflict with main": { mergeable: "CONFLICTING" },
    "a second removal since verify": { removed: [ejectedAt(-40), ejectedAt(-20)] },
    "a branch_protection_failure": { removed: [ejectedAt(-20, "branch_protection_failure")] },
  })) {
    const found = read(change);
    assert.deepEqual([found.state, found.requeue], ["red", undefined], what);
  }
});

for (const [what, also, mergeable, only = verifiedAt(-60)] of [
  ["a check still runs", [{ ...passed, name: "verify on Windows", status: "IN_PROGRESS", conclusion: null }], "MERGEABLE"],
  ["a commit status is still pending", [{ __typename: "StatusContext", context: "deploy", state: "PENDING" }], "MERGEABLE"],
  ["mergeability is not yet known", [], "UNKNOWN"],
  ["its only verify is running again", [], "MERGEABLE", { ...passed, status: "IN_PROGRESS", conclusion: null }],
]) {
  test(`16.12 · while ${what}, a removal that could otherwise be put back reads as pending, and one that could not stays red`, () => {
    const options = { since: minutes(-60), now: at, graceMs: 10 * 60_000 };
    const read = ({ verify = only, ...change } = {}) => readPull(pull({ checks: [verify, ...also], mergeable, removed: [ejectedAt(-20)], ...change }), options);
    assert.deepEqual(read(), { state: "pending", head: "h1" });
    for (const [blocked, change] of Object.entries({
      "a draft": { draft: true },
      "the hold label": { labels: ["hold"] },
      "no passed verify": { verify: verifiedAt(-30, { conclusion: "SKIPPED" }) },
      "no verify at all": { verify: verifiedAt(-60, { name: "verify on Windows" }) },
      ...(only.completedAt && { "a second removal since verify": { removed: [ejectedAt(-40), ejectedAt(-20)] } }),
      "a branch_protection_failure": { removed: [ejectedAt(-20, "branch_protection_failure")] },
    })) {
      const found = read(change);
      assert.deepEqual([found.state, found.requeue], ["red", undefined], blocked);
    }
  });
}

test("16.12 · the watcher's read of a pull request on GitHub learns when verify finished, so a removal before that does not stop the put-back and a second one since it does", async () => {
  const removed = [ejectedAt(-50), ejectedAt(-20)];
  const look = async (verify) => {
    const gh = async (args) => {
      assert.equal(args[1], "graphql", args.join(" "));
      const { completedAt, ...unasked } = verify;
      const answered = args.find((one) => one.startsWith("query=")).includes("completedAt") ? verify : unasked;
      return { stdout: JSON.stringify({ data: { repository: { pullRequest: pull({ checks: [answered], removed }) } } }), stderr: "" };
    };
    return lookOnGitHub(41, { repo: join(tmpdir(), "no-checkout-16-12"), since: minutes(-60), now: () => at, gh });
  };
  assert.equal((await look(verifiedAt(-30))).requeue, "PR_41", "one removal since verify finished");
  const twice = await look(verifiedAt(-60));
  assert.deepEqual([twice.state, twice.requeue], ["red", undefined], "two removals since verify finished");
});

const unwaited = (queue) => queue.calls.filter((args) => args[2] === "unwait");
const removedGreen = (change = {}) => pull({ checks: [verifiedAt(-60)], removed: [ejectedAt(5)], ...change });

test("16.12 · the watcher puts a green pull request the merge queue removed back at its head once, though it had enqueued that head before and no engine slot is free, with no session and its event wait kept", async (t) => {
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

test("16.12 · for ten minutes after a put-back the watcher waits for GitHub to show it queued, then gives a pull request still out its usual queue red", async (t) => {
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

test("16.12 · a second removal on a head already put back starts a fix session, the put-back uncounted, even when verify ran again between them, and a new head is put back afresh", async (t) => {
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

test("16.12 · a pull request whose fix sessions are spent is still put back, and only one still out ten minutes later gets the review", async (t) => {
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

test("16.12 · a refused put-back is tried again at the next look, and the third refusal on a head starts the usual handling at that same look, the head not put back again", async (t) => {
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

test("16.12 · each refused put-back is logged, the first two as to be tried again and the third as giving up on the head", async (t) => {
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

test("16.12 · refused put-backs are counted on each head afresh", async (t) => {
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

test("16.12 · a put-back accepted after a refusal starts the ten-minute wait, not a session", async (t) => {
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
  test(`16.12 · ${what} on the head within ten minutes of a put-back gets its fix session at once`, async (t) => {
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
  test(`16.12 · a removed pull request is waited on with no session while ${what}, and put back once that has settled`, async (t) => {
    const queue = await queueBox(t);
    queue.shows = removedGreen(change);
    await queue.look(20);
    assert.deepEqual([queue.enqueued, queue.fixes.length, unwaited(queue)], [[], 0, []]);
    queue.shows = removedGreen();
    await queue.look(5);
    assert.deepEqual([queue.enqueued, queue.fixes.length], [[["PR_41", "h1"]], 0]);
  });
}

test("16.12 · a removal made after a flake retry on the same head is put back once before any fix session, neither the retry nor the put-back counted", async (t) => {
  const queue = await queueBox(t);
  queue.options.refresh = async () => {};
  const read = queue.options.look;
  queue.options.look = async () => failingTests;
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

test("16.14 · a pull request the merge queue removed on failed security checks starts a fix session on the security brief, naming them and how to reproduce a code-scanning alert, recorded as a security one, though the session starts a look after the queue red was read", async (t) => {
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

test("16.14 · only the failed security checks of the removal the red is for count: an earlier removal's, checks that could not be read and a removal with no security check left get the ordinary brief", async (t) => {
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

test("16.14 · a pull request's own code-scanning red is told how to reproduce the alert too, and a red of the secret check alone, its own or the queue's, is told no scan", async (t) => {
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

test("16.14 · the watcher's read of a merge-queue removal names its failed security jobs, a code-scanning job that failed at a setup step left out, and the fix session it starts is a security one naming those, or an ordinary one when none is left", async (t) => {
  const unread = { commit: "q790", minute: -50, run: 7900 };
  const setupOnly = { commit: "q791", minute: -40, run: 7901, jobs: [
    ["CodeQL analyze (c-cpp)", "Initialize CodeQL"], ["CodeQL verdict", "CodeQL analysed"], ["Analyze (actions)", "Run actions/checkout@v5"], ["verify on Linux", "test"]] };
  const mixed = { commit: "q792", minute: -30, run: 7902, jobs: [
    ["CodeQL analyze (javascript-typescript)", "Initialize CodeQL"], ["CodeQL analyze (python)", "Set up job"], ["CodeQL verdict", "Judge new alerts"],
    ["Analyze (actions)", "Perform CodeQL Analysis"], ["secret-check", "Run actions/checkout@v5"], ["verify on Linux", "test"]] };
  const read = (gh) => (pr) => lookOnGitHub(pr, { repo: join(tmpdir(), "no-checkout-16-14"), since: minutes(-60), now: () => at, gh });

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

test("16.15 · a CodeQL verdict that judged nothing, its analysis unfinished or the alerts unread, is rerun with no fix session, then starts an ordinary one; a judged alert, a failed analysis or an open alert stays a security red", async (t) => {
  const jobOf = (name, step) => ({ name, conclusion: "failure", steps: 6, failed: step });
  const runsOf = (attempt, ...jobs) => [{ id: 7, attempt, status: "completed", repo: "storytree-ai/storytree", jobs }];
  const verdictOnly = redChecks(securityCheck("CodeQL verdict", 7, minutes(-5)));
  const both = redChecks(securityCheck("CodeQL analyze (c-cpp)", 7, minutes(-6)), securityCheck("CodeQL verdict", 7, minutes(-5)));

  for (const [what, scan, jobs] of [
    ["an analysis that did not finish", both, [jobOf("CodeQL analyze (c-cpp)", "Initialize CodeQL"), jobOf("CodeQL verdict", "CodeQL analysed")]],
    ["alerts that could not be read", verdictOnly, [jobOf("CodeQL verdict", "Read the alerts")]],
  ]) {
    const b = await box(t);
    const reruns = [];
    b.options.rerun = async (run) => { reruns.push(run.id); };
    await handOff(b);
    for (const attempt of [1, 2]) {
      b.looks[41] = scanSetup(scan, runsOf(attempt, ...jobs), undefined);
      await watchOnce(b.options);
    }
    assert.deepEqual(reruns, [7, 7], `${what}: rerun below three attempts`);
    assert.equal(b.fixes.length, 0, `${what}: with no fix session`);
    b.looks[41] = scanSetup(scan, runsOf(3, ...jobs), undefined);
    await watchOnce(b.options);
    assert.deepEqual(reruns, [7, 7], `${what}: no rerun once spent`);
    assert.equal(b.fixes.length, 1, what);
    assert.match(b.fixes[0].brief, /--log-failed/, `${what}: an ordinary fix session`);
    assert.doesNotMatch(b.fixes[0].brief, /code-scanning\/alerts/, what);
    assert.equal((await saved(b)).fixes[0].security, undefined, what);
  }

  assert.deepEqual(scanSetup(verdictOnly, runsOf(1, jobOf("CodeQL verdict", "Judge new alerts")), undefined), verdictOnly, "a verdict that judged a new alert");
  assert.deepEqual(scanSetup(both, runsOf(1, jobOf("CodeQL analyze (c-cpp)", "Perform CodeQL Analysis"), jobOf("CodeQL verdict", "CodeQL analysed")), undefined), both, "a failed analysis proper");
  assert.deepEqual(scanSetup(verdictOnly, runsOf(1, jobOf("CodeQL verdict", "Read the alerts")), 2), verdictOnly, "an open alert on the pull request's ref");
});

test("4.81 · the factory box's final hand command asks CI health at the pull request head, refuses the missing contract's full title before any wait, hold or record, accepts the same head once health passes, and defers only for keep-open", async (t) => {
  const b = await box(t);
  const missingTitle = "7.3 · The guarantee has its numbered test";
  const health = ["health", "contracts", "increment_one", "--commit", "head-41"];
  let refused = true, started = 0;
  const lines = [];
  b.options.storytree = async (args) => {
    b.calls.push(args);
    if (args[0] === "health" && refused) throw new Error(missingTitle);
    return "";
  };
  const options = { ...b.options, out: (line) => lines.push(line), ownerOf: async () => undefined, project: async () => undefined,
    viewOf: async (pr) => ({ ...view(pr), headRefOid: `head-${pr}` }), pidFile: join(b.dir, "watch.pid"), argsOf: async () => "", startWatcher: async () => { started++; return 1; } };
  assert.equal(await main(["hand", "41", "increment_one", "--session", SESSION], options), 1);
  assert.deepEqual(lines, [`not handed over: ${missingTitle}`]);
  assert.deepEqual(b.calls, [health], "the health check is the only storytree call");
  assert.deepEqual(await readdir(b.dir), [], "no hand-off record was written");
  assert.equal(started, 0, "no watcher starts for a refused hand-over");

  refused = false;
  b.calls.length = 0;
  lines.length = 0;
  assert.equal(await main(["hand", "41", "increment_one", "--session", SESSION], options), 0, lines.join("\n"));
  assert.deepEqual(b.calls.map((args) => args.slice(0, 4)), [health.slice(0, 4), ["arc", "increment", "wait", "increment_one"], ["workspace", "hold", "41", "--holder"]]);
  assert.equal((await saved(b)).pr, 41);
  assert.equal(started, 1);

  refused = true;
  b.calls.length = 0;
  assert.equal(await main(["hand", "42", "increment_one", "--keep-open", "--session", SESSION], options), 0);
  assert.ok(!b.calls.some(([family]) => family === "health"), "keep-open writes its hand-off without the final health check");
});

test("4.81 · the factory direct library hand-over checks the head before its first write and keeps the full refusal through the ssh fallback, then accepts it; keep-open defers and a remote refusal returns unchanged", async (t) => {
  const missingTitle = "7.3 · The guarantee has its numbered test";
  const directCalls = [];
  await assert.rejects(handThroughLibrary({ pr: 41, increment: "increment_one", session: SESSION, branch: "claude/pr-41", head: "head-library", now: () => at,
    storytree: async (args) => { directCalls.push(args); throw new Error(missingTitle); } }), (error) => {
    assert.equal(error.message, `not handed over: ${missingTitle}`);
    return true;
  });
  assert.deepEqual(directCalls, [["health", "contracts", "increment_one", "--commit", "head-library"]], "the refused direct route writes no wait or hold");

  const home = await mkdtemp(join(tmpdir(), "factory-watch-contracts-"));
  t.after(() => removeTemp(home));
  const file = join(home, "agent-pool.json");
  await writeFile(file, JSON.stringify({ lanes: join(home, "lanes") }));
  const lines = [], written = [];
  let refused = true;
  const noSsh = async () => { throw new Error("spawn ssh ENOENT"); };
  const options = { home, env: { AGENT_POOL_CONFIG: file }, onBox: false, session: SESSION, out: (line) => lines.push(line), remote: noSsh,
    ownViewOf: async (pr) => ({ ...view(pr), headRefOid: `head-${pr}` }),
    here: async (args) => { written.push(args); if (args[0] === "health" && refused) throw new Error(missingTitle); return ""; } };
  assert.equal(await main(["handover", "41", "increment_one"], options), 1);
  assert.ok(lines.includes(`could not hand it over through the library either: not handed over: ${missingTitle}`), lines.join("\n"));
  assert.deepEqual(written, [["health", "contracts", "increment_one", "--commit", "head-41"]], "the fallback writes neither its event wait nor its claim hold");

  refused = false;
  written.length = 0;
  lines.length = 0;
  assert.equal(await main(["handover", "41", "increment_one"], options), 0, lines.join("\n"));
  assert.deepEqual(written.map((args) => args.slice(0, 4)), [
    ["health", "contracts", "increment_one", "--commit"], ["arc", "increment", "wait", "increment_one"], ["workspace", "hold", "41", "--holder"],
  ]);
  assert.deepEqual(written[0], ["health", "contracts", "increment_one", "--commit", "head-41"]);

  refused = true;
  written.length = 0;
  assert.equal(await main(["handover", "42", "increment_one", "--keep-open"], options), 0);
  assert.ok(!written.some(([family]) => family === "health"), "the library route defers its check for keep-open too");

  const remote = await handOver({ pr: 43, increment: "increment_one", session: SESSION, onBox: false, local: async () => {},
    remote: async () => { throw Object.assign(new Error("ssh returned the hand-over refusal"), { stdout: `not handed over: ${missingTitle}\n` }); } });
  assert.equal(remote.code, 1);
  assert.deepEqual(remote.lines, [`not handed over: ${missingTitle}`]);
});

test("4.81 · the factory box refuses a final hand-over whose view has no headRefOid before any wait, hold or watcher record", async (t) => {
  const b = await box(t);
  const missingTitle = "7.3 · The guarantee has its numbered test";
  const lines = [];
  let started = 0;
  b.options.storytree = async (args) => {
    b.calls.push(args);
    if (args[0] === "health") throw new Error(missingTitle);
    return "";
  };
  const options = { ...b.options, out: (line) => lines.push(line), ownerOf: async () => undefined, project: async () => undefined,
    viewOf: async (pr) => ({ ...view(pr), headRefOid: undefined }), pidFile: join(b.dir, "watch.pid"), argsOf: async () => "", startWatcher: async () => { started++; return 1; } };
  assert.equal(await main(["hand", "41", "increment_one", "--session", SESSION], options), 1, lines.join("\n"));
  assert.deepEqual(lines, [`not handed over: ${missingTitle}`]);
  assert.deepEqual(b.calls, [["health", "contracts", "increment_one", "--commit", undefined]], "the absent head cannot skip the health preflight");
  assert.deepEqual(await readdir(b.dir), [], "no hand-off record was written");
  assert.equal(started, 0, "no watcher starts for a refused hand-over");
});

test("4.81 · the factory library fallback refuses a final hand-over with no head before its event wait or claim hold", async (t) => {
  const home = await mkdtemp(join(tmpdir(), "factory-watch-no-head-"));
  t.after(() => removeTemp(home));
  const file = join(home, "agent-pool.json");
  await writeFile(file, JSON.stringify({ lanes: join(home, "lanes") }));
  const missingTitle = "7.3 · The guarantee has its numbered test";
  const lines = [], written = [];
  const options = { home, env: { AGENT_POOL_CONFIG: file }, onBox: false, session: SESSION, out: (line) => lines.push(line),
    ownViewOf: async () => { throw new Error("GitHub is unavailable"); },
    ownBranchOf: async () => "claude/pr-41",
    remote: async () => { throw new Error("spawn ssh ENOENT"); },
    here: async (args) => { written.push(args); if (args[0] === "health") throw new Error(missingTitle); return ""; } };
  assert.equal(await main(["handover", "41", "increment_one"], options), 1, lines.join("\n"));
  assert.ok(lines.includes(`could not hand it over through the library either: not handed over: ${missingTitle}`), lines.join("\n"));
  assert.deepEqual(written, [["health", "contracts", "increment_one", "--commit", undefined]], "the fallback's absent head cannot skip the health preflight");
});

test("4.81 · the factory's reads of a pull request take its head commit from GitHub: the box's view asks gh pr view for headRefOid, and a hand-over's own read takes it from the REST answer", { skip: process.platform !== "linux" && "platform:linux: the fake gh is a bash script" }, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "factory-watch-view-"));
  t.after(() => removeTemp(dir));
  const bin = join(dir, "bin"), file = join(dir, "agent-pool.json");
  await mkdir(bin);
  await writeFile(file, JSON.stringify({ checkout: dir, lanes: join(dir, "lanes") }));
  await writeFile(join(bin, "view.json"), JSON.stringify({ ...view(41), headRefOid: "head-view" }));
  await writeFile(join(bin, "rest.json"), JSON.stringify(restPull({ sha: "head-41" })));
  await writeFile(join(bin, "gh"), `#!/usr/bin/env bash
here="$(dirname "$0")"
case "$1 $2" in
  "pr view") printf '%s\n' "$@" > "$here/request"; cat "$here/view.json" ;;
  "api repos/storytree-ai/storytree/pulls/41") cat "$here/rest.json" ;;
  *) exit 1 ;;
esac
`);
  await chmod(join(bin, "gh"), 0o755);
  const path = process.env.PATH;
  t.after(() => { process.env.PATH = path; });
  process.env.PATH = [bin, path].join(delimiter);
  const doors = boxDefaults({ home: dir, env: { AGENT_POOL_CONFIG: file } });

  const seen = await doors.viewOf(41);
  const request = await readFile(join(bin, "request"), "utf8");
  const args = request.trim().split("\n");
  const fields = args[args.indexOf("--json") + 1]?.split(",") ?? [];
  assert.ok(fields.includes("headRefOid"), `the real VIEW request asks for the head commit: ${request}`);
  assert.equal(seen.headRefOid, "head-view");
  const found = await doors.ownViewOf(41);
  assert.equal(found.headRefOid, "head-41");
});

const restRepo = (full) => ({ name: full.split("/")[1], full_name: full, owner: { login: full.split("/")[0] } });
const restPull = ({ on = HOME, from = on, sha = "41".repeat(20), state = "open", merged_at = null } = {}) => ({
  number: 41, state, merged_at, head: { ref: "claude/pr-41", sha, repo: from === null ? null : restRepo(from) }, base: { repo: restRepo(on) },
});

async function restHandover(t, { pull = restPull(), on = HOME, flags = [], owner, unreadable = false, refusal } = {}) {
  const home = await mkdtemp(join(tmpdir(), "factory-watch-rest-"));
  t.after(() => removeTemp(home));
  const file = join(home, "agent-pool.json");
  await writeFile(file, JSON.stringify({ lanes: join(home, "lanes") }));
  const path = process.env.PATH;
  t.after(() => { process.env.PATH = path; });
  process.env.PATH = home;
  const lines = [], writes = [], sshed = [];
  const exec = async (command, args) => {
    if (command === "gh") {
      if (unreadable || args.join(" ") !== `api repos/${on}/pulls/41`) throw Object.assign(new Error(`gh ${args.join(" ")}`), { stderr: "HTTP 403: GraphQL is not available" });
      return { stdout: JSON.stringify(pull) };
    }
    writes.push(args.slice(2));
    if (refusal && args[2] === "health") throw new Error(refusal);
    return { stdout: "" };
  };
  try {
    const code = await main(["handover", "41", "increment_one", ...flags], { home, env: { AGENT_POOL_CONFIG: file }, onBox: false, session: SESSION, platform: "linux", exec,
      out: (line) => lines.push(line), ownerOf: async () => owner, holds: async () => false, ownBranchOf: async () => "claude/cloud-harness",
      remote: async (args) => { sshed.push(args); throw new Error("spawn ssh ENOENT"); } });
    return { code, lines, text: lines.join("\n"), writes, sshed };
  } finally {
    process.env.PATH = path;
  }
}

const held = (branch) => ["workspace", "hold", "41", "--holder", SESSION, "--branch", branch, "--increment", "increment_one"];

function assertHeldFromTheRest({ code, text, writes }, sha) {
  assert.equal(code, 0, text);
  assert.equal(writes.length, 3, `${text}\n${JSON.stringify(writes)}`);
  const [preflight, wait, hold] = writes;
  assert.deepEqual(preflight, ["health", "contracts", "increment_one", "--commit", sha], "the health preflight checks the pull request's own head commit");
  assert.deepEqual(wait.slice(0, 4), ["arc", "increment", "wait", "increment_one"]);
  assert.deepEqual(hold, held("claude/pr-41"), text);
}

test("16.18 · a hand-over where GitHub's GraphQL is refused checks the pull request's own head commit and holds the claims on its own head branch, read from storytree-ai/storytree's REST API, never on the branch of the folder it runs from", async (t) => {
  assertHeldFromTheRest(await restHandover(t), "41".repeat(20));
});

test("16.18 · a hand-over of a pull request on another repository, named by --repo or by the increment's library, reads that repository's REST API and holds its head branch", async (t) => {
  const website = "storytree-ai/storytree-website";
  const pull = restPull({ on: website, sha: "5e".repeat(20) });
  assertHeldFromTheRest(await restHandover(t, { pull, on: website, flags: ["--repo", website] }), "5e".repeat(20));
  assertHeldFromTheRest(await restHandover(t, { pull, on: website, owner: { folder: "/srv/web", home: "/h", name: "storytree-website", repo: website } }), "5e".repeat(20));
});

test("16.18 · a hand-over read through the REST API refuses a pull request whose head is on a fork or that GitHub does not place, and one that is merged or closed, with exit 1 and nothing written", async (t) => {
  const notOurs = /^not handed over: PR #41's head is not on storytree-ai\/storytree, or GitHub did not say where it is/;
  const refused = [
    ["a fork", restPull({ from: "mallory/storytree" }), notOurs],
    ["no head repository", restPull({ from: null }), notOurs],
    ["merged", restPull({ state: "closed", merged_at: "2026-10-04T10:00:00Z" }), /^not handed over: PR #41 on storytree-ai\/storytree is merged, not open/],
    ["closed", restPull({ state: "closed" }), /^not handed over: PR #41 on storytree-ai\/storytree is closed, not open/],
  ];
  for (const [why, pull, says] of refused) {
    const { code, lines, text, writes, sshed } = await restHandover(t, { pull });
    assert.equal(code, 1, `${why}: ${text}`);
    assert.equal(lines.length, 1, `${why}: ${text}`);
    assert.match(lines[0], says, why);
    assert.deepEqual([writes, sshed], [[], []], `${why}: nothing is written, and the box is not asked`);
  }
});

test("16.18 · a --keep-open hand-over that cannot read GitHub at all runs no health preflight, records the event wait and holds the claims on the local branch's name", async (t) => {
  const { code, text, writes } = await restHandover(t, { unreadable: true, flags: ["--keep-open"] });
  assert.equal(code, 0, text);
  assert.equal(writes.length, 2, `${text}\n${JSON.stringify(writes)}`);
  const [wait, hold] = writes;
  assert.deepEqual(wait.slice(0, 6), ["arc", "increment", "wait", "increment_one", "--for", "event"], text);
  assert.deepEqual(hold, held("claude/cloud-harness"), text);
});

test("16.18 · a final hand-over that cannot read GitHub at all still runs the health preflight, with no head commit, and when it is refused exits 1 with nothing waited on or held", async (t) => {
  const refusal = "7.3 · The guarantee has its numbered test";
  const { code, lines, text, writes } = await restHandover(t, { unreadable: true, refusal });
  assert.equal(code, 1, text);
  assert.ok(lines.includes(`could not hand it over through the library either: not handed over: ${refusal}`), text);
  assert.deepEqual(writes, [["health", "contracts", "increment_one", "--commit", undefined]], `the preflight runs with no head, and nothing is waited on or held: ${text}`);
});
