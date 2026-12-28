import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import { removeTemp } from "@storytree/test-waits";

import { gateSteps as repoSteps } from "./index.mjs";

import { runGate } from "./gate.mjs";

const own = { steps: async () => ({ parts: repoSteps, owners: repoSteps.map(() => "repo-checks"), graph: { "repo-checks": [] } }), partsOff: () => [], hold: async () => () => {} };
const gate = (options) => runGate({ ...own, ...options });

function checkout(t) {
  const root = mkdtempSync(path.join(tmpdir(), "gate-"));
  t.after(() => removeTemp(root));
  return { root };
}

const SURROUNDING = ["STORYTREE_TEST_SCOPE", "GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR", "GIT_OBJECT_DIRECTORY"];
const harness = "packages/repo-checks/src/door/test.mjs";

function write(root, file, text) {
  mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
  writeFileSync(path.join(root, file), text);
}

function ownCheckout(t) {
  const before = SURROUNDING.map((name) => [name, process.env[name]]);
  for (const name of SURROUNDING) delete process.env[name];
  t.after(() => {
    for (const [name, value] of before) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });
  const { root } = checkout(t);
  git(root, "init", "-q");
  return root;
}

function git(root, ...args) {
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...args], { cwd: root, stdio: ["ignore", "pipe", "pipe"] });
}

function branch(t) {
  const root = ownCheckout(t);
  const files = {
    "package.json": JSON.stringify({ name: "root", private: true }),
    "packages/a/package.json": JSON.stringify({ name: "@x/a" }),
    "packages/a/src/a.mjs": "export const a = 1;\n",
    "packages/a/src/a.test.mjs": 'import "./a.mjs";\n',
    "packages/repo-checks/package.json": JSON.stringify({ name: "@x/repo-checks" }),
    [harness]: 'import "./held.mjs";\n',
    "packages/repo-checks/src/door/held.mjs": "export const held = 1;\n",
    "packages/repo-checks/src/door/other.mjs": "export const other = 1;\n",
  };
  for (const [file, text] of Object.entries(files)) write(root, file, text);
  git(root, "add", "-A");
  git(root, "commit", "-q", "-m", "base");
  git(root, "update-ref", "refs/remotes/origin/main", "HEAD");
  return root;
}

test("13.1 the gate installs an uninstalled worktree before its first check, and one it cannot install leaves every check NOT RUN", async (t) => {
  const root = ownCheckout(t);
  const calls = [];
  const code = await gate({ root, provision: () => (calls.push("install"), 0), run: async (step) => (calls.push(step), 0), log: () => {} });
  assert.deepEqual(calls, ["install", "lint", "check:seed-records", "check:leaks", "check:secrets", "check:evidence", "check:capture-runs", "fyi:comment-hatches", "typecheck", "test"]);
  assert.equal(code, 0);

  const ran = [];
  const output = [];
  const refused = await gate({ root, provision: (log) => (log("this worktree is FRESH, not installed"), 1), run: async (step) => (ran.push(step), 0), log: (line) => output.push(line) });
  assert.deepEqual(ran, [], "no check runs against a worktree with no modules");
  assert.equal(refused, 1);
  assert.match(output.at(-1), /NOT RUN\s+typecheck.*worktree not installed/);
  assert.match(output.at(-1), /NOT RUN\s+test.*worktree not installed/);
});

test("13.3 the gate takes its hold after its contributed checks and before typecheck, and waits for its asynchronous release after its table; a failing contributed check or a worktree it cannot install takes none", async (t) => {
  const root = ownCheckout(t);
  const calls = [];
  let releaseStarted;
  const started = new Promise((resolve) => { releaseStarted = resolve; });
  let finishRelease;
  const finishing = new Promise((resolve) => { finishRelease = resolve; });
  const hold = async ({ what }) => (calls.push(`take for ${what}`), async () => { calls.push("release started"); releaseStarted(); await finishing; calls.push("release finished"); });
  let completed = false;
  const running = gate({ root, hold, provision: () => (calls.push("install"), 0), run: async (step) => (calls.push(step), 0), log: (line) => line.includes("results:") && calls.push("table") }).then((code) => (completed = true, code));
  await started;
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(completed, false, "the gate stays incomplete while its release is pending");
  assert.deepEqual(calls, ["install", "lint", "check:seed-records", "check:leaks", "check:secrets", "check:evidence", "check:capture-runs", "fyi:comment-hatches", "take for pnpm gate", "typecheck", "test", "table", "release started"]);
  finishRelease();
  assert.equal(await running, 0);
  assert.deepEqual(calls.slice(-3), ["table", "release started", "release finished"]);

  calls.length = 0;
  await gate({ root, hold, provision: () => 1, run: async (step) => (calls.push(step), 0), log: () => {} });
  assert.deepEqual(calls, []);

  const listing = repoSteps.map((step) => (step.name === "check:capability-list" ? { ...step, when: undefined } : step));
  const steps = async () => ({ parts: listing, owners: listing.map(() => "repo-checks"), graph: { "repo-checks": [] } });
  const taken = [];
  const output = [];
  const queued = ({ what }) => (taken.push(what), new Promise(() => {}));
  const code = await gate({ root, steps, hold: queued, run: async (step) => (step === "check:capability-list" ? 1 : 0), log: (line) => output.push(line) });
  assert.deepEqual(taken, [], "a failed check takes no hold, so another run's cannot make it wait");
  assert.equal(code, 1);
  assert.match(output.at(-1), /FAIL\s+check:capability-list — exit 1/);
  assert.match(output.at(-1), /NOT RUN\s+typecheck — .*check:capability-list/);
  assert.match(output.at(-1), /NOT RUN\s+test — .*check:capability-list/);
});

async function queued(root) {
  const calls = [];
  const output = [];
  const code = await gate({
    root,
    steps: async () => ({ parts: [], owners: [], graph: {} }),
    hold: async ({ what }) => (calls.push(`take for ${what}`), () => calls.push("release")),
    run: async (step) => (calls.push(step), 0),
    log: (line) => output.push(line),
  });
  assert.equal(code, 0, output.join("\n"));
  return { calls, said: output.join("\n") };
}

const unheld = ["typecheck", "test"];
const held = ["take for pnpm gate", "typecheck", "test", "release"];

test("13.3 the gate takes no hold on a checkout with no change against origin/main, and takes it for a change that selects a test", async (t) => {
  const root = branch(t);

  const unchanged = await queued(root);
  assert.deepEqual(unchanged.calls, unheld, unchanged.said);
  assert.match(unchanged.said, /\bno (run )?hold\b/i);

  write(root, "packages/a/src/a.mjs", "export const a = 2;\n");
  const changed = await queued(root);
  assert.deepEqual(changed.calls, held, changed.said);
});

test("13.3 the gate reads its scope with the test run's harness entry: a change to a file the test run imports takes the hold, and one it does not, reaching no test, takes none", async (t) => {
  const root = branch(t);

  write(root, "packages/repo-checks/src/door/other.mjs", "export const other = 2;\n");
  const outside = await queued(root);
  assert.deepEqual(outside.calls, unheld, outside.said);

  write(root, "packages/repo-checks/src/door/held.mjs", "export const held = 2;\n");
  const inside = await queued(root);
  assert.deepEqual(inside.calls, held, inside.said);
});

test("13.4 the gate hands its steps --guidance only when given it", async (t) => {
  const { root } = checkout(t);
  const seen = [];
  const step = { name: "check:reads-guidance", when: ({ guidance }) => (seen.push(guidance), { run: false, reason: "only read" }), command: () => ({ command: process.execPath, args: [], shell: false }) };
  const steps = async () => ({ parts: [step], owners: ["reader"], graph: { reader: [] } });
  for (const guidance of [undefined, true]) await gate({ root, steps, guidance, run: async () => 0, log: () => {} });
  assert.deepEqual(seen, [false, true]);
});
