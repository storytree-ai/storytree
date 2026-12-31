import assert from "node:assert/strict";
import { readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";

import { hand, HOME, main, readPull, recordVerdict, watchOnce } from "./watch.mjs";
import { at, minutes, SESSION, box, pull, failed, passed, red, handOff, saved, conflictOn, ci, flaky } from "./testing/watch-box.mjs";

test("4.2 · a red pull request starts exactly one fix session at a time, and only with an engine slot free", async (t) => {
  const b = await box(t);
  await handOff(b);
  b.looks[41] = red;
  b.noRoom();
  await watchOnce(b.options);
  assert.equal(b.fixes.length, 0, "no slot, no fix");
  assert.equal(b.calls.filter(([, , verb]) => verb === "unwait").length, 0, "and the increment stays parked");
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

test("4.37 · a review session's one verdict decides the red: retried, retried after queuing the flaky test's investigation, fixed again, or put to the owner by its question", async (t) => {
  const retried = async (kind) => {
    const b = await box(t);
    const reruns = [];
    b.options.rerun = async (one) => { reruns.push(one.id); };
    await handOff(b);
    b.looks[41] = flaky({ outside: false });
    for (let round = 0; round < 3; round++) { await watchOnce(b.options); b.live.clear(); }
    assert.equal(b.reviews.length, 1);
    assert.match(b.reviews[0].brief, /`pnpm storytree health investigate --test "<title>" --unit <packages\/x> --seen "PR #41 at <head>" --evidence "[^`]*" --found "[^`]*" --increment increment_one`/);
    assert.match(b.reviews[0].brief, /factory\/plugins\//);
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
  assert.deepEqual((await saved(b)).fixes.at(-1).verdict, { kind: "elsewhere", summary: "3.19 is slow on Windows", queued: "increment_slow" });
});

test("4.37 · the watcher's log says what a retried red's review judged: random for a flake, a test elsewhere (with its queued investigation) for another, and how it was retried", async (t) => {
  const logged = async (kind, queued) => {
    const b = await box(t);
    b.options.rerun = async () => {};
    await handOff(b);
    b.looks[41] = flaky({ outside: false });
    for (let round = 0; round < 3; round++) { await watchOnce(b.options); b.live.clear(); }
    await recordVerdict({ dir: b.dir, pr: 41, kind, summary: "random timing on a loaded runner", ...(queued ? { queued } : {}) });
    await watchOnce(b.options);
    return b.lines.at(-1);
  };
  assert.match(await logged("flake"), / PR #41 red, which its review judged random: its failed runs rerun$/);
  assert.match(await logged("elsewhere"), / PR #41 red, which its review judged a test elsewhere: its failed runs rerun$/);
  assert.match(await logged("elsewhere", "increment_slow"), / PR #41 red, which its review judged a test elsewhere \(queued as increment_slow\): its failed runs rerun$/);
});

const reviewedFlake = async (t) => {
  const b = await box(t);
  b.options.rerun = async () => {};
  await handOff(b);
  b.looks[41] = flaky({ outside: false });
  for (let round = 0; round < 3; round++) { await watchOnce(b.options); b.live.clear(); }
  return b;
};
const elsewhereVerdict = async (b, flagName) => {
  const outs = [];
  const code = await main(["verdict", "41", "elsewhere", "--summary", "3.19 is slow on Windows", flagName, "increment_slow"], { ...b.options, out: (line) => outs.push(line) });
  assert.equal(code, 0, outs.join("\n"));
  return (await saved(b)).fixes.at(-1).verdict;
};
const queuedLog = / PR #41 red, which its review judged a test elsewhere \(queued as increment_slow\): its failed runs rerun$/;

test("4.70 · `watch.mjs verdict <pr> elsewhere --queued <increment>` saves the verdict as { kind, summary, queued }, and the watcher's log says the test elsewhere was queued as that increment", async (t) => {
  const b = await reviewedFlake(t);
  assert.deepEqual(await elsewhereVerdict(b, "--queued"), { kind: "elsewhere", summary: "3.19 is slow on Windows", queued: "increment_slow" });
  await watchOnce(b.options);
  assert.match(b.lines.at(-1), queuedLog);
});

test("4.70 · `watch.mjs verdict <pr> elsewhere --parked <increment>`, the flag's old name, saves the same verdict as --queued does, and the log says queued", async (t) => {
  const b = await reviewedFlake(t);
  assert.deepEqual(await elsewhereVerdict(b, "--parked"), { kind: "elsewhere", summary: "3.19 is slow on Windows", queued: "increment_slow" });
  await watchOnce(b.options);
  assert.match(b.lines.at(-1), queuedLog);
});

test("4.70 · the verdict command's usage names [--queued <increment>] and no longer [--parked <increment>]", async (t) => {
  const b = await reviewedFlake(t);
  const outs = [];
  assert.equal(await main(["verdict", "41", "maybe", "--summary", "unsure"], { ...b.options, out: (line) => outs.push(line) }), 2);
  const usage = outs.join("\n");
  assert.ok(usage.includes("[--queued <increment>]"), usage);
  assert.ok(!usage.includes("--parked"), usage);
});

test("4.70 · a hand-off saved before the rename, its verdict holding parked, makes the watcher's log say the test elsewhere was queued as that increment", async (t) => {
  const b = await reviewedFlake(t);
  await recordVerdict({ dir: b.dir, pr: 41, kind: "elsewhere", summary: "3.19 is slow on Windows" });
  const record = await saved(b);
  record.fixes.at(-1).verdict = { kind: "elsewhere", summary: "3.19 is slow on Windows", parked: "increment_slow" };
  await writeFile(join(b.dir, "41.json"), `${JSON.stringify(record, null, 2)}\n`);
  await watchOnce(b.options);
  assert.match(b.lines.at(-1), queuedLog);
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
  assert.match(brief, /node packages\/agent-pool\/src\/watch\.mjs verdict 41 owner --summary "[^"]+" --question <question>/, "the raised or found question is recorded as an owner verdict");
});

test("4.69 · an owner verdict from an ordinary fix session on a red pull request starts no further session, clears the event wait naming the question and lets the claims go", async (t) => {
  const b = await box(t);
  await handOff(b);
  b.looks[41] = red;
  await watchOnce(b.options);
  assert.equal(b.fixes.length, 1);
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

test("4.69 · an owner verdict ends the hand-off at the next look after its session ends, and not before, while the pull request is a draft reading pending", async (t) => {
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

test("4.69 · an owner verdict ends the hand-off while the pull request reads green outside the merge queue, and does not enqueue it", async (t) => {
  const b = await askedOwner(t);
  b.looks[41] = reading({ checks: [passed] });
  assert.deepEqual(b.looks[41], { state: "pending", head: "h1", stranded: "PR_41" });
  b.live.clear();
  await watchOnce(b.options);
  await endedOnTheQuestion(b);
  assert.doesNotMatch(b.lines.join("\n"), /still red/, "a green pull request is not logged as red");
});

test("4.69 · an owner verdict ends the hand-off of a pull request the merge queue removed, and does not put it back", async (t) => {
  const b = await askedOwner(t);
  b.looks[41] = reading({ checks: [{ ...passed, completedAt: minutes(-60) }], removed: [{ createdAt: minutes(-20), reason: "failed_checks" }] });
  assert.deepEqual([b.looks[41].state, b.looks[41].requeue], ["red", "PR_41"]);
  b.live.clear();
  await watchOnce(b.options);
  await endedOnTheQuestion(b);
});

test("4.69 · an owner verdict on a hand-off held past three days ends it on the question, not back on its arc", async (t) => {
  const b = await askedOwner(t);
  b.tick(3 * 86_400_000 + 60_000);
  b.looks[41] = draft();
  b.live.clear();
  await watchOnce(b.options);
  await endedOnTheQuestion(b);
  assert.doesNotMatch(b.lines.join("\n"), /still red/, "a pending pull request is not logged as red");
});

test("4.69 · an owner verdict from the session that reaches the session cap ends the hand-off on the question, with no owner wait", async (t) => {
  const b = await askedOwner(t, { cap: 1 });
  b.live.clear();
  await watchOnce(b.options);
  await endedOnTheQuestion(b);
});

test("4.69 · an owner verdict ends a hand-off that conflicts with main with its sessions spent on the question, not back on its arc", async (t) => {
  const b = await askedOwner(t, { cap: 1 });
  b.looks[41] = conflictOn("h1");
  b.live.clear();
  await watchOnce(b.options);
  await endedOnTheQuestion(b);
});

test("4.69 · a pull request that merged after an owner verdict still closes its increment as landed", async (t) => {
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

test("4.69 · a pull request whose head is not on its repository keeps its own handling despite an owner verdict", async (t) => {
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

test("4.69 · a pull request whose increment closed withdrawn is held off the merge queue despite an owner verdict", async (t) => {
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

test("4.69 · the watcher's log names the pull request an owner verdict ends and the question it waits on, saying a green one is green and a draft pending", async (t) => {
  for (const [look, state] of [[draft(), "pending"], [reading({ checks: [passed] }), "green"]]) {
    const b = await askedOwner(t);
    b.looks[41] = look;
    b.live.clear();
    await watchOnce(b.options);
    assert.match(b.lines.join("\n"), new RegExp(`PR #41\\b.*\\b${state}\\b.*question_abc`), `${state}: said in the log`);
  }
});
