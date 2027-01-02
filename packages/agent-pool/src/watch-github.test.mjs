import assert from "node:assert/strict";
import { readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { fc, propertyCheck } from "@storytree/property-checks";

import { asRun, HOME, isFixSession, onMain, failedOnQueue, queueOutcome, queueRemovals, readFailures, readPull, reachOf, jobFields, lookOnGitHub, readScan, scanSetup, watchOnce } from "./watch.mjs";
import { askedGh } from "./testing/watcher/asked-gh.mjs";
import { at, minutes, box, pull, failed, passed, red, handOff, saved, logged, job, ci } from "./testing/watch-box.mjs";

const verifiedAt = (minute, extra = {}) => ({ ...passed, completedAt: minutes(minute), ...extra });
const ejectedAt = (minute, reason = "failed_checks") => ({ createdAt: minutes(minute), reason });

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

test("4.26 · a fix session counts as running while its runner runs", () => {
  assert.ok(isFixSession("/usr/bin/node /home/m/code/storytree03/packages/agent-pool/src/runner.mjs run /l/watch/fix-41-1-brief.md log err"));
  assert.ok(isFixSession("C:\\node.exe D:\\a\\storytree\\packages\\agent-pool\\src\\runner.mjs run C:\\l\\watch\\fix-41-1-brief.md log err"), "a Windows command line");
  assert.ok(!isFixSession("/usr/bin/node /home/m/code/storytree03/packages/agent-pool/src/runner.mjs status"));
  assert.ok(!isFixSession("vim runner.mjs"));
  assert.ok(!isFixSession(""), "a process that is gone");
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
  const started = performance.now();
  assert.deepEqual(readFailures([ci([job("verify on Linux", logged("✖ ".repeat(25_000) + "x", "✖ 1.2 · spaced out (3ms)   ", "✖ no time"))])], reach).tests, ["1.2 · spaced out"],
    "a long line of marks with no test in it is read at once");
  assert.ok(performance.now() - started < 500);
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

test("4.34 · a plugin under factory/plugins/ is a unit of its own: in the pull request's reach when it changes it and outside it when it does not, with its failed tests placed under its package or single-file heading and in the repeat pass", () => {
  const changed = reachOf(["factory/plugins/voice/src/listen.ts", "factory/plugins/README.md", "packages/library/src/a.ts"]);
  assert.deepEqual([...changed].sort(), ["factory/plugins/voice", "packages/library"]);
  const red = job("verify on Linux", logged("  FAIL    factory/plugins/voice — 3 s"));
  assert.equal(readFailures([ci([red])], changed).outside, false, "a plugin the pull request changes is in reach");
  assert.equal(readFailures([ci([red])], reachOf(["packages/library/src/a.ts"])).outside, true, "a plugin it does not change is outside its reach");
  const where = (...lines) => readFailures([ci([job("verify on Windows 1/2", logged(...lines))])], reachOf([])).where;
  assert.deepEqual(where("=== factory/plugins/voice ===", "✖ 1.1 · it listens (5ms)", "=== factory/plugins/mail/src/send.test.ts ===", "✖ 2.1 · it sends (7ms)",
    "  FAIL    factory/plugins/voice — 3 s", "  FAIL    factory/plugins/mail — 4 s"),
  { "1.1 · it listens": "factory/plugins/voice", "2.1 · it sends": "factory/plugins/mail" }, "each test is placed in the plugin of its own heading");
  assert.deepEqual(where("=== packages/keys ===", "repeat: 1 new test, 5 times each: factory/plugins/voice/src/listen.test.ts › 3.4 · it hears", "✖ 3.4 · it hears (3ms)"),
    { "3.4 · it hears": "factory/plugins/voice" }, "a repeat-pass failure is placed by the plugin of the file its repeat line lists it under");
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

test("4.65 · a unit killed for a hung file reads as that file's failure and its files' own failed subtests, and a file the kill cut short with no failed subtest of its own is no failing test", () => {
  const reach = reachOf(["packages/agent-pool/src/watch.mjs"]);
  const hung = "its last reported test ended, and its process sat idle without exiting (a handle left open or an exit that hangs, or a test waiting in a synchronous call that uses no CPU)";
  const harness = ["[Error: test failed] {", "  code: 'ERR_TEST_FAILURE',", "  failureType: 'testCodeFailure',", "  cause: 'test failed',", "  exitCode: 1,", "  signal: null", "}"];
  const windows = job("verify on Windows 1/2", logged("=== packages/cli ===",
    "test harness: completed failure", "D:\\a\\storytree\\storytree\\packages\\cli\\src\\families\\drain.test.ts:1:1 › packages\\cli\\src\\families\\drain.test.ts (179518.6344 ms)", ...harness,
    "test harness: completed failure", "D:\\a\\storytree\\storytree\\packages\\cli\\src\\front-door.test.ts:1:1 › packages\\cli\\src\\front-door.test.ts (95274.3623 ms)", ...harness,
    "✔ 1.34 · the friction family's drain answers (1364.6649ms)",
    "✖ packages\\cli\\src\\families\\drain.test.ts (179518.6344ms)",
    "✔ 1.1 in a project folder, `library search` finds a note written through the library (7885.1023ms)",
    "✔ 1.43 · a title holding a terminal escape prints without its escape byte (5450.1631ms)",
    "✖ packages\\cli\\src\\front-door.test.ts (95274.3623ms)",
    "✖ 15.3 the command line's status reads the plan (657ms)",
    "✖ packages\\cli\\src\\journey.test.ts (900ms)",
    `test harness: packages/cli failed after 282.9 s (limit 1270 s, learned), killed; packages/cli/src/families/drain.test.ts: ${hung}`,
    "results:",
    `  FAIL    packages/cli — failed after 282.9 s (limit 1270 s, learned), killed; packages/cli/src/families/drain.test.ts: ${hung}`));
  const read = readFailures([ci([windows])], reach);
  assert.deepEqual(read.units, ["packages/cli"]);
  assert.ok(read.tests.includes("packages/cli/src/families/drain.test.ts"), `the killed file is read as the FAIL row names it: ${JSON.stringify(read.tests)}`);
  assert.ok(read.tests.includes("15.3 the command line's status reads the plan"), `a file's own failed subtest is still read: ${JSON.stringify(read.tests)}`);
  assert.deepEqual(read.tests.filter((name) => /front-door/.test(name)), [], "a file the kill cut short, with no failed subtest of its own, is no failing test");
  assert.equal(read.where["packages/cli/src/families/drain.test.ts"], "packages/cli");
  assert.equal(read.where["15.3 the command line's status reads the plan"], "packages/cli");
  const plain = readFailures([ci([job("verify on Linux", logged("=== packages/library ===", "✖ packages/library/src/a.test.ts (12ms)", "  FAIL    packages/library — 3 s"))])], reach);
  assert.deepEqual(plain.tests, ["packages/library/src/a.test.ts"], "a unit no kill ended still reads its file-level failure");
  const named = readFailures([ci([job("verify on Linux", logged("=== guidance ===", "✖ guidance/src/b.test.ts (5ms)",
    `  FAIL    guidance — failed after 9 s, killed; guidance/src/a.test.ts: ${hung}`, "  FAIL    packages/library — 3 s"))])], reach);
  assert.deepEqual(named.tests, ["guidance/src/a.test.ts"], "a file-level failure printed under the killed unit's own heading is the kill's cut-short file, though two units failed");
});

const PASSED_WITH_MARK = "✔ 4.65 · a unit killed for a hung file reads as that file's failure alone: a file the kill cut short, whose ✖ line has no failed subtest of its own, is no failing test, and a failed subtest's ✖ line is still read (0.4427ms)";

test("4.34 · only a line that starts with the failure mark is a failed test: a passing title or printed output holding the mark is not one, and an indented failure or one behind gh's job and step columns still is", () => {
  const read = (log) => readFailures([ci([job("verify on Linux", log)])], reachOf([]));
  const red = read(logged("=== packages/agent-pool ===", PASSED_WITH_MARK, "the watcher printed ✖ 9.9 · a quoted line (1ms)", "✖ 3.5 · a lane launches (9ms)", "  FAIL    packages/agent-pool — 3 s"));
  assert.deepEqual(red.tests, ["3.5 · a lane launches"]);
  assert.deepEqual(red.where, { "3.5 · a lane launches": "packages/agent-pool" });
  assert.deepEqual(read(logged("    ✖ 3.6 · a nested test fails (4ms)")).tests, ["3.6 · a nested test fails"], "an indented failure");
  assert.deepEqual(read(`verify on Linux\tRun the gate\t${logged("✖ 3.7 · a column test fails (5ms)")}`).tests, ["3.7 · a column test fails"], "a failure behind the job and step columns");
});

test("4.65 · a unit killed for a hung file reads as that file's failure alone when its log holds a passing test whose title holds the failure mark", () => {
  const killed = "killed; packages/agent-pool/src/watch.test.mjs: its last reported test ended, and its process sat idle without exiting";
  const read = readFailures([ci([job("verify on Linux", logged("=== packages/agent-pool ===", PASSED_WITH_MARK, `  FAIL    packages/agent-pool — failed after 9 s, ${killed}`))])], reachOf([]));
  assert.deepEqual(read.tests, ["packages/agent-pool/src/watch.test.mjs"]);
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

test("4.65 · a subtest the FAIL row lists as killed mid-test is no failing test, its whole name matched though it holds a semicolon, whatever the row prints after it", () => {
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

test("4.65 · a failed subtest the FAIL row does not list is still read beside a listed one, though its name starts a listed name, and so is a listed name failing in another unit", () => {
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

test("4.78 · the red a failed security check reads as says when the last of those security checks finished, and says nothing when none of them names a time", () => {
  const options = { since: minutes(-60), now: at, graceMs: 10 * 60_000 };
  const check = (name, completedAt = null) => ({ ...failed, name, completedAt });
  const read = readPull(pull({ checks: [check("secret-check", minutes(10)), check("CodeQL", minutes(30)), check("Analyze (javascript-typescript)", minutes(20)), check("Analyze (actions)"), check("verify on Windows", minutes(50))] }), options);
  assert.deepEqual(read.security, ["secret-check", "CodeQL", "Analyze (javascript-typescript)", "Analyze (actions)"]);
  assert.equal(read.failedAt, minutes(30));
  const untimed = readPull(pull({ checks: [check("CodeQL"), check("verify on Windows", minutes(50))] }), options);
  assert.deepEqual(untimed.security, ["CodeQL"]);
  assert.equal("failedAt" in untimed, false);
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

test("4.56 · the advanced-setup CodeQL verdict's reds that analysed nothing (CodeQL analysed, Read the alerts) are rerun as setup reds; its Judge new alerts red, or any analysis red beside it that is not a setup step, stays a security red", () => {
  const options = { since: minutes(-60), now: at, graceMs: 10 * 60_000 };
  const check = (name, run) => ({ ...failed, name, detailsUrl: `https://github.com/storytree-ai/storytree/actions/runs/${run}/job/${run}0` });
  const jobOf = (name, step) => ({ name, conclusion: "failure", steps: 6, failed: step });
  const runsOf = (...jobs) => [{ id: 7, attempt: 1, status: "completed", repo: "storytree-ai/storytree", jobs }];

  const both = readPull(pull({ checks: [passed, check("CodeQL analyze (c-cpp)", 7), check("CodeQL verdict", 7)] }), options);
  assert.deepEqual(both.security, ["CodeQL analyze (c-cpp)", "CodeQL verdict"]);
  const unrun = scanSetup(both, runsOf(jobOf("CodeQL analyze (c-cpp)", "Initialize CodeQL"), jobOf("CodeQL verdict", "CodeQL analysed")), undefined);
  assert.equal(unrun.security, undefined, "an analysis that failed in setup and the verdict that saw it is no security finding");
  assert.deepEqual(unrun.runner.runs.map((one) => [one.id, one.attempt]), [[7, 1]]);
  assert.match(unrun.why, /CodeQL analysed/);

  const verdictOnly = readPull(pull({ checks: [passed, check("CodeQL verdict", 7)] }), options);
  const unread = scanSetup(verdictOnly, runsOf(jobOf("CodeQL verdict", "Read the alerts")), undefined);
  assert.equal(unread.security, undefined);
  assert.deepEqual(unread.runner.runs.map((one) => one.id), [7]);
  assert.match(unread.why, /Read the alerts/);

  assert.deepEqual(scanSetup(verdictOnly, runsOf(jobOf("CodeQL verdict", "Judge new alerts")), undefined), verdictOnly, "a verdict that judged a new alert stays a security red");
  assert.deepEqual(scanSetup(both, runsOf(jobOf("CodeQL analyze (c-cpp)", "Initialize CodeQL"), jobOf("CodeQL verdict", "Judge new alerts")), undefined), both);
  assert.deepEqual(scanSetup(both, runsOf(jobOf("CodeQL analyze (c-cpp)", "Perform CodeQL Analysis"), jobOf("CodeQL verdict", "CodeQL analysed")), undefined), both, "a failed analysis proper stays a security red");
  assert.deepEqual(scanSetup(verdictOnly, runsOf(jobOf("CodeQL verdict", "Read the alerts")), 2), verdictOnly, "an open alert on the merge ref stays a security red");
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

test("4.72 · a failed verify or automerge of a run cancelled for a newer run of its concurrency group is not red; it stays red beside a job of that run that really failed, when its run was not superseded, and when it is another run's", () => {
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

test("4.80 · the checks of a run that a newer run of the same workflow and event replaced are left out of the watcher's look on GitHub, a security check and the queue put-back's verify included; it stays red for the newer run's own failure, another workflow or event, a newer run that skipped every job, a failed commit status, a check of no workflow run and a list GitHub says is longer than it gave", async () => {
  const LIST = "W_capability_list", CI = "W_ci", CODEQL = "W_codeql";
  const urlOf = (name, workflow, runNumber, event = "pull_request") =>
    `https://github.com/${HOME}/actions/runs/${80_480_000_000 + [LIST, CI, CODEQL].indexOf(workflow) * 100_000 + (event === "push" ? 50_000 : 0) + runNumber}/job/${80_480_000_000 + runNumber}${name.length}`;
  const check = (name, workflow, runNumber, conclusion, { event = "pull_request", completedAt = minutes(-40) } = {}) => ({ __typename: "CheckRun", name,
    status: conclusion ? "COMPLETED" : "IN_PROGRESS", conclusion, completedAt: conclusion ? completedAt : null, detailsUrl: urlOf(name, workflow, runNumber, event),
    annotations: { nodes: [] }, checkSuite: { workflowRun: { event, runNumber, workflow: { id: workflow } } } });
  const ofNoRun = (conclusion, job) => ({ __typename: "CheckRun", name: "pages deploy", status: "COMPLETED", conclusion, completedAt: minutes(-40),
    detailsUrl: `https://pages.example/deploys/${job}`, annotations: { nodes: [] }, checkSuite: { workflowRun: null } });
  const look = (checks, { more = false, removed = [] } = {}) => {
    const raw = { ...pull({ head: "h480", removed }), commits: { nodes: [{ commit: { statusCheckRollup: { contexts: { pageInfo: { hasNextPage: more }, nodes: checks } } } }] } };
    return lookOnGitHub(480, { repo: join(tmpdir(), "no-checkout-4.80"), since: minutes(-60), now: () => at, gh: askedGh(raw) });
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
  assert.deepEqual([rest.why, rest.logs, rest.runs], ["lint failed", [urlOf("lint", LIST, 4910)], [80_480_000_000 + 4910]], "the red reads by the newer run alone");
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

test("4.29 · the watcher reads a pull request's red below the rerun limit as the runner's when its failed log shows the browser crashing at launch, so its runner reading names that fault", async () => {
  const api = `repos/${HOME}`;
  const checks = [{ ...failed, name: "verify on macOS", detailsUrl: `https://github.com/${HOME}/actions/runs/96330/job/963301` }];
  const routes = {
    [`${api}/actions/runs/96330`]: { id: 96330, run_attempt: 1, status: "completed", repository: { full_name: HOME } },
    [`${api}/actions/runs/96330/jobs?filter=latest&per_page=100`]: { jobs: [
      { id: 963301, name: "verify on macOS", conclusion: "failure", steps: [{ name: "test", conclusion: "failure" }], runner_name: "macos-1" },
    ] },
  };
  const gh = async (args) => {
    if (args[1] === "graphql") return { stdout: JSON.stringify({ data: { repository: { pullRequest: pull({ checks }) } } }), stderr: "" };
    if (args[0] === "run") return { stdout: "verify on macOS\ttest\tbrowserType.launch: Target page, context or browser has been closed\nverify on macOS\ttest\tsignal=SIGSEGV\n", stderr: "" };
    if (args[1] === "--paginate") return { stdout: "packages/agent-pool/src/watch.mjs\n", stderr: "" };
    if (!(args[1] in routes)) throw new Error(`no route ${args.join(" ")}`);
    return { stdout: typeof routes[args[1]] === "string" ? routes[args[1]] : JSON.stringify(routes[args[1]]), stderr: "" };
  };

  const look = await lookOnGitHub(41, { repo: join(tmpdir(), "no-checkout-4-29"), since: minutes(-60), now: () => at, gh });

  assert.equal(look.runner?.why, "verify on macOS: the browser crashed at launch", "a first attempt's failed log is read, and the crash it shows is the runner's");
});

test("4.76 · the red a merge-queue removal for failed checks reads as carries the pull request's id to put it back when its latest verify passed and no other failed-checks removal came since that verify finished", () => {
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

test("4.76 · a removal's red carries no put-back for a draft or held pull request, no passed latest verify, a conflict with main, a second removal since verify, or a branch_protection_failure", () => {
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
  test(`4.76 · while ${what}, a removal that could otherwise be put back reads as pending, and one that could not stays red`, () => {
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

test("4.76 · the watcher's read of a pull request on GitHub learns when verify finished, so a removal before that does not stop the put-back and a second one since it does", async () => {
  const removed = [ejectedAt(-50), ejectedAt(-20)];
  const look = async (verify) => {
    const gh = async (args) => {
      assert.equal(args[1], "graphql", args.join(" "));
      const { completedAt, ...unasked } = verify;
      const answered = args.find((one) => one.startsWith("query=")).includes("completedAt") ? verify : unasked;
      return { stdout: JSON.stringify({ data: { repository: { pullRequest: pull({ checks: [answered], removed }) } } }), stderr: "" };
    };
    return lookOnGitHub(41, { repo: join(tmpdir(), "no-checkout-4-76"), since: minutes(-60), now: () => at, gh });
  };
  assert.equal((await look(verifiedAt(-30))).requeue, "PR_41", "one removal since verify finished");
  const twice = await look(verifiedAt(-60));
  assert.deepEqual([twice.state, twice.requeue], ["red", undefined], "two removals since verify finished");
});
