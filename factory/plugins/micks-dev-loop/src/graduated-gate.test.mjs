import assert from "node:assert/strict";
import { test } from "node:test";

import { checkGraduated, graduatedFor } from "./graduated-gate.mjs";
import { checkout, gate } from "./testing.mjs";

const SELF_EQUAL = 'import assert from "node:assert/strict";\nimport { test } from "node:test";\n\ntest("adds", () => {\n  assert.equal(add(1, 2), add(1, 2));\n});\n';
const UNKINDED = 'import { test } from "node:test";\n\ntest("draws on Windows", { skip: "flaky" }, () => {});\n';
const WAITS = 'import { setTimeout as delay } from "node:timers/promises";\nimport { test } from "node:test";\n\ntest("settles", async () => {\n  await delay(50);\n});\n';

const checksWith = ({ selfEqual, skip }) => [
  { id: "check_tautology", title: "Tautological expected value", graduated: [{ part: "a value asserted equal to itself", enforcedBy: "self-equal-assertion", ...selfEqual }] },
  { id: "check_skips", title: "Skips carry their kind", graduated: [{ part: "a skip with no kinded reason", enforcedBy: "unkinded-skip", ...skip }] },
  { id: "check_waits", title: "Waits go through test-waits", graduated: [{ part: "a sleep written by hand", enforcedBy: "hand-written-wait", trial: "2026-11-17" }] },
  { id: "check_other", title: "Not graduated" },
];

async function run(root, checks) {
  const out = [];
  const err = [];
  const code = await checkGraduated(root, async (read) => (checks === undefined ? undefined : read(checks)), { log: (line) => out.push(line), error: (line) => err.push(line) });
  return { code, out: out.join("\n"), err: err.join("\n") };
}

test("7.24 · a trip of a part graduated past its trial fails check:graduated, printing its file, line, test and fix; a trip of a part on trial is printed and does not fail it", async (t) => {
  const { root, write, git } = checkout(t, {}, "claude/increment-a");
  write("packages/till/src/add.test.ts", SELF_EQUAL);
  write("packages/till/src/draw.test.ts", UNKINDED);
  git("add", "--", "packages/till/src/add.test.ts", "packages/till/src/draw.test.ts");

  const trial = await run(root, checksWith({ selfEqual: { trial: "2026-10-17" }, skip: { trial: "2026-10-17" } }));
  assert.equal(trial.code, 0, "every trip is of a part on trial");
  assert.match(trial.out, /packages\/till\/src\/add\.test\.ts:5 · self-equal-assertion · on trial since 2026-10-17, so it does not fail the gate/);
  assert.match(trial.out, /packages\/till\/src\/draw\.test\.ts:3 · test "draws on Windows" · unkinded-skip · on trial since 2026-10-17/);
  assert.match(trial.out, /fix: /);

  const struck = await run(root, checksWith({ selfEqual: { trial: "2026-10-17" }, skip: { trial: "2026-10-17", struck: "2026-11-01" } }));
  assert.equal(struck.code, 1, "the skip's part is past its trial");
  assert.match(struck.err, /packages\/till\/src\/draw\.test\.ts:3 · test "draws on Windows" · unkinded-skip · graduated past its trial, so it fails the gate\n {4}part: a skip with no kinded reason \(check_skips\)\n {4}fix: .*kind/);
  assert.match(struck.out, /add\.test\.ts:5 · self-equal-assertion · on trial/, "the trial's trip is still printed");

  const beforeTrials = await run(root, checksWith({ selfEqual: {}, skip: { trial: "2026-10-17" } }));
  assert.equal(beforeTrials.code, 1, "a part graduated before trials reads as past its trial");
  assert.match(beforeTrials.err, /add\.test\.ts:5 · self-equal-assertion · graduated past its trial/);
});

test("7.24 · a hand-written wait's trip names the @storytree/test-waits helper to use instead as its fix", async (t) => {
  const { root, write, git } = checkout(t, {}, "claude/increment-a");
  write("packages/till/src/settle.test.ts", WAITS);
  git("add", "--", "packages/till/src/settle.test.ts");
  const { code, out } = await run(root, checksWith({ selfEqual: {}, skip: {} }));
  assert.equal(code, 0);
  assert.match(out, /settle\.test\.ts:5 · hand-written-wait · on trial since 2026-11-17[^\n]*\n {4}part: a sleep written by hand \(check_waits\)\n {4}fix: [^\n]*@storytree\/test-waits' waitUntil or quietFor/);
});

test("7.24 · an unnumbered test title's trip names the test and, as its fix, tells the writer to lead the title with its contract number (N.M ·)", async (t) => {
  const { root, write, git } = checkout(t, { "packages/till/package.json": "{}\n" }, "claude/increment-a");
  write("packages/till/src/total.test.ts", 'import { test } from "node:test";\n\ntest("totals the till", () => {});\n');
  git("add", "--", "packages/till/src/total.test.ts");
  const titles = { id: "check_titles", title: "Tests carry their contract number", graduated: [{ part: "a test title with no contract number", enforcedBy: "unnumbered-test-title", trial: "2026-11-17" }] };
  const { code, out } = await run(root, [...checksWith({ selfEqual: {}, skip: {} }), titles]);
  assert.equal(code, 0);
  const trip = /total\.test\.ts:3 · test "totals the till" · unnumbered-test-title · on trial since 2026-11-17[^\n]*\n {4}part: a test title with no contract number \(check_titles\)\n {4}fix: ([^\n]*)/.exec(out);
  assert.ok(trip, `the trip is printed with its test and part:\n${out}`);
  assert.match(trip[1], /contract number/, "the fix names the contract number");
  assert.match(trip[1], /`N\.M ·`/, "the fix shows the form the title leads with");
});

test("7.24 · check:graduated passes a branch with no trip without reading the library, and fails when the library a trip needs cannot be read", async (t) => {
  const { root, write, git } = checkout(t, {}, "claude/increment-a");
  write("packages/till/src/add.test.ts", 'test("adds", () => assert.equal(add(1, 2), 3));\n');
  git("add", "--", "packages/till/src/add.test.ts");
  const clean = await run(root, undefined);
  assert.equal(clean.code, 0);
  assert.match(clean.out, /no graduated check trips on this branch/);

  write("packages/till/src/add.test.ts", SELF_EQUAL);
  git("add", "--", "packages/till/src/add.test.ts");
  assert.equal((await run(root, undefined)).code, 1, "a trip whose part the library cannot say fails");
});

test("7.24 · the gate runs check:graduated on a branch against origin/main, and leaves it NOT RUN with its reason where there is no origin/main", async (t) => {
  const { root, git } = checkout(t, {}, "claude/increment-a");
  assert.deepEqual(graduatedFor(root), { run: true, reason: "the branch is checked against origin/main" });
  assert.ok((await gate(root)).calls.includes("check:graduated"));

  git("update-ref", "-d", "refs/remotes/origin/main");
  const without = graduatedFor(root);
  assert.equal(without.run, false);
  assert.match(without.reason, /origin\/main is not in this checkout/);
  const { calls, table } = await gate(root);
  assert.ok(!calls.includes("check:graduated"));
  assert.match(table, /NOT RUN check:graduated — origin\/main is not in this checkout/);
});

test("7.24 · an unlocked role drop's trip names, as its fix, taking the lock first (LOCK TABLE) or a helper that sets lock_timeout and retries", async (t) => {
  const { root, write, git } = checkout(t, {}, "claude/increment-a");
  write("packages/till/src/teardown.test.ts", 'const cloud = "cloud_role";\nawait withTestClient(async (client) => {\n  await client.query(`DROP OWNED BY "${cloud}"`);\n});\n');
  git("add", "--", "packages/till/src/teardown.test.ts");
  const drops = { id: "check_drops", title: "Role drops take the lock first", graduated: [{ part: "a DROP OWNED BY with no lock taken", enforcedBy: "unlocked-role-drop", trial: "2026-11-27" }] };
  const { code, out } = await run(root, [...checksWith({ selfEqual: {}, skip: {} }), drops]);
  assert.equal(code, 0);
  const trip = /teardown\.test\.ts:3 · unlocked-role-drop · on trial since 2026-11-27[^\n]*\n {4}part: a DROP OWNED BY with no lock taken \(check_drops\)\n {4}fix: ([^\n]*)/.exec(out);
  assert.ok(trip, `the trip is printed with its part:\n${out}`);
  assert.match(trip[1], /LOCK TABLE/, "the fix names taking the lock first");
  assert.match(trip[1], /lock_timeout/, "the fix names a helper that sets lock_timeout");
});

test("7.24 · an unlistened Postgres client's trip names, as its fix, listening for the client's errors where it is made (.on(\"error\"), so a server-side terminate while it is idle is no uncaught error (escape_a00674eb02b5)", async (t) => {
  const { root, write, git } = checkout(t, {}, "claude/increment-a");
  write("packages/till/src/open.ts", 'import pg from "pg";\nexport async function open(url) {\n  const client = new pg.Client(url);\n  await client.connect();\n  return client;\n}\n');
  git("add", "--", "packages/till/src/open.ts");
  const listens = { id: "check_pg_errors", title: "Postgres clients listen for their errors", graduated: [{ part: "a Postgres client with no error listener", enforcedBy: "unlistened-pg-client", trial: "2026-11-28" }] };
  const { code, out } = await run(root, [...checksWith({ selfEqual: {}, skip: {} }), listens]);
  assert.equal(code, 0);
  const trip = /open\.ts:3 · unlistened-pg-client · on trial since 2026-11-28[^\n]*\n {4}part: a Postgres client with no error listener \(check_pg_errors\)\n {4}fix: ([^\n]*)/.exec(out);
  assert.ok(trip, `the trip is printed with its part:\n${out}`);
  assert.match(trip[1], /\.on\("error"/, "the fix names listening for the client's error event");
  assert.match(trip[1], /uncaught/, "the fix names the uncaught error it prevents");
});

test("7.24 · an unbounded browser file's trip names, as its fix, bounding the file's life with a forced exit after its last test (a setTimeout(() => process.exit(), …).unref(), as forest's endChrome does), so a browser that outlives its close or kill cannot hold the process (escape_0e086c8a3aca)", async (t) => {
  const { root, write, git } = checkout(t, {}, "claude/increment-a");
  write("packages/till/src/browser.test.ts", 'import { chromium } from "playwright-core";\nimport { after } from "node:test";\nconst browser = await chromium.launch();\nafter(() => browser.close());\n');
  git("add", "--", "packages/till/src/browser.test.ts");
  const bounded = { id: "check_browser_life", title: "A browser test file bounds its own life", graduated: [{ part: "a browser launched in a file with no forced exit", enforcedBy: "unbounded-browser-file", trial: "2026-12-05" }] };
  const { code, out } = await run(root, [...checksWith({ selfEqual: {}, skip: {} }), bounded]);
  assert.equal(code, 0);
  const trip = /browser\.test\.ts:3 · unbounded-browser-file · on trial since 2026-12-05[^\n]*\n {4}part: a browser launched in a file with no forced exit \(check_browser_life\)\n {4}fix: ([^\n]*)/.exec(out);
  assert.ok(trip, `the trip is printed with its part:\n${out}`);
  assert.match(trip[1], /forced exit/, "the fix names the forced exit");
  assert.match(trip[1], /process\.exit/, "the fix shows the call that ends the process");
  assert.match(trip[1], /last test/, "the fix says the exit bounds the file after its last test");
});

test("7.24 · a non-excluding lock's trip names, as its fix, chaining each caller on the previous one (or running one caller at a time), so a second concurrent caller waits for the first (escape_a68ab6d46f4a)", async (t) => {
  const { root, write, git } = checkout(t, {}, "claude/increment-a");
  write("packages/till/src/stand.test.mjs", 'const stand = {\n  lock: async (fn) => {\n    await fn();\n  },\n};\n');
  git("add", "--", "packages/till/src/stand.test.mjs");
  const locks = { id: "check_locks", title: "A lock stand-in excludes", graduated: [{ part: "a lock stand-in that runs its caller at once", enforcedBy: "non-excluding-lock", trial: "2026-12-08" }] };
  const { code, out } = await run(root, [...checksWith({ selfEqual: {}, skip: {} }), locks]);
  assert.equal(code, 0);
  const trip = /stand\.test\.mjs:2 · non-excluding-lock · on trial since 2026-12-08[^\n]*\n {4}part: a lock stand-in that runs its caller at once \(check_locks\)\n {4}fix: ([^\n]*)/.exec(out);
  assert.ok(trip, `the trip is printed with its part:\n${out}`);
  assert.match(trip[1], /chain each caller on the previous one/, "the fix names chaining each caller on the previous one");
  assert.match(trip[1], /one caller at a time/, "the fix names running one caller at a time");
});
