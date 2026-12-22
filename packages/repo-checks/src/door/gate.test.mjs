import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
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

test("13.1 the gate installs an uninstalled worktree before its first check, and one it cannot install leaves every check NOT RUN", async (t) => {
  const { root } = checkout(t);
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
  const { root } = checkout(t);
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

test("13.4 the gate hands its steps --guidance only when given it", async (t) => {
  const { root } = checkout(t);
  const seen = [];
  const step = { name: "check:reads-guidance", when: ({ guidance }) => (seen.push(guidance), { run: false, reason: "only read" }), command: () => ({ command: process.execPath, args: [], shell: false }) };
  const steps = async () => ({ parts: [step], owners: ["reader"], graph: { reader: [] } });
  for (const guidance of [undefined, true]) await gate({ root, steps, guidance, run: async () => 0, log: () => {} });
  assert.deepEqual(seen, [false, true]);
});
