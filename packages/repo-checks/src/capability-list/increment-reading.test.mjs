import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import { INCREMENT_LINES } from "@storytree/session-management/testing/increment-lines";
import { removeTemp } from "@storytree/test-waits";

import * as capabilityList from "./capability-list.mjs";
import { branchTree, capabilityListFor, incrementOfBranch } from "./capability-list.mjs";
import { runGate } from "@storytree/base-dev-loop";
import { gateSteps } from "../door/index.mjs";
import { tree, cloudBranch, eventFile, dependabotEvent, personEvent } from "./testing/fixtures.mjs";

test("4.1 a branch naming no increment leaves the check NOT RUN with its reason; the gate runs it on an increment's branch", async (t) => {
  assert.equal(incrementOfBranch("claude/increment-ca8ba53211b7-f8f424"), "increment_ca8ba53211b7");
  assert.equal(incrementOfBranch("claude/dazzling-jones-f96c61"), undefined);
  const root = mkdtempSync(path.join(tmpdir(), "capability-list-gate-"));
  t.after(() => removeTemp(root));
  const git = (...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd: root, stdio: "pipe" });
  git("init", "-q", "-b", "claude/dazzling-jones-f96c61");
  writeFileSync(path.join(root, "README.md"), "readme\n");
  git("add", "-A");
  git("commit", "-qm", "base");
  git("update-ref", "refs/remotes/origin/main", "HEAD");
  assert.deepEqual(capabilityListFor(root, { GITHUB_HEAD_REF: "claude/increment-ca8ba53211b7-f8f424" }), { run: true, reason: "claude/increment-ca8ba53211b7-f8f424 is increment_ca8ba53211b7's" }, "CI's pull request head names the branch");

  const gate = async () => {
    const calls = [];
    const output = [];
    const steps = async () => ({ parts: gateSteps, owners: gateSteps.map(() => "repo-checks"), graph: { "repo-checks": [] } });
    const code = await runGate({ root, steps, partsOff: () => [], run: async (step) => { calls.push(step); return step === "check:capability-list" ? 1 : 0; }, log: (line) => output.push(line) });
    return { code, calls, table: output.at(-1) };
  };
  const unnamed = await gate();
  assert.equal(unnamed.code, 0);
  assert.ok(!unnamed.calls.includes("check:capability-list"));
  assert.match(unnamed.table, /NOT RUN\s+check:capability-list.*names no increment/);

  git("checkout", "-q", "-b", "claude/increment-ca8ba53211b7-f8f424");
  const named = await gate();
  assert.equal(named.code, 1);
  assert.ok(named.calls.includes("check:capability-list"));
  assert.match(named.table, /FAIL\s+check:capability-list/);
});

function pullRequestEvent(t, body) {
  const dir = mkdtempSync(path.join(tmpdir(), "capability-list-event-"));
  t.after(() => removeTemp(dir));
  const file = path.join(dir, "event.json");
  writeFileSync(file, JSON.stringify({ pull_request: { body } }));
  return file;
}

test("4.1 in CI a pull request whose head branch names no increment is, with no Increment line in its body, the first increment the body names; the branch's own increment wins, and a body naming none leaves it undefined", (t) => {
  const body = "Fixes the handover.\n\nIncrement increment_d1c0285bed2d (and not increment_0123456789ab).";
  const env = { GITHUB_EVENT_PATH: pullRequestEvent(t, body) };
  assert.equal(capabilityList.incrementOf(cloudBranch, env), "increment_d1c0285bed2d");
  assert.equal(capabilityList.incrementOf("claude/increment-ca8ba53211b7-f8f424", env), "increment_ca8ba53211b7", "the branch's increment wins over the body's");
  assert.equal(capabilityList.incrementOf(cloudBranch, { GITHUB_EVENT_PATH: pullRequestEvent(t, "increment_d1c0285bed2 is too short, and so is nothing at all") }), undefined);
  assert.equal(capabilityList.incrementOf(cloudBranch, { GITHUB_EVENT_PATH: pullRequestEvent(t, null) }), undefined, "a pull request with no body");
  assert.equal(capabilityList.incrementOf(cloudBranch, {}), undefined, "no event payload");
  assert.equal(capabilityList.incrementOf(cloudBranch, { GITHUB_EVENT_PATH: path.join(tmpdir(), "capability-list-no-such-event.json") }), undefined, "an unreadable event payload");
});

const FOLLOW_UP = "Follows increment_4e8a6fe2b805.";
const incrementOfBody = (t, ...lines) => capabilityList.incrementOf(cloudBranch, { GITHUB_EVENT_PATH: pullRequestEvent(t, lines.join("\r\n")) });

test("4.1 in CI a pull request whose head branch names no increment is the one on its body's Increment line, not another named first, with CRLF line ends, leading spaces, any letter case and text after the id; the branch's own increment still wins", (t) => {
  assert.equal(incrementOfBody(t, FOLLOW_UP, "", "Increment: increment_d1c0285bed2d", "", "Fixes the handover."), "increment_d1c0285bed2d");
  assert.equal(incrementOfBody(t, FOLLOW_UP, "   Increment: increment_d1c0285bed2d"), "increment_d1c0285bed2d", "leading spaces");
  assert.equal(incrementOfBody(t, FOLLOW_UP, "increment: INCREMENT_D1C0285BED2D"), "increment_d1c0285bed2d", "letter case");
  assert.equal(incrementOfBody(t, FOLLOW_UP, "Increment: increment_d1c0285bed2d (the handover)."), "increment_d1c0285bed2d", "text after the id");
  const env = { GITHUB_EVENT_PATH: pullRequestEvent(t, `${FOLLOW_UP}\r\nIncrement: increment_d1c0285bed2d`) };
  assert.equal(capabilityList.incrementOf("claude/increment-ca8ba53211b7-f8f424", env), "increment_ca8ba53211b7", "the branch's increment wins over the line's");
});

test("4.1 of two Increment lines in a pull request body the first is its increment", (t) => {
  assert.equal(incrementOfBody(t, FOLLOW_UP, "Increment: increment_d1c0285bed2d", "Increment: increment_0123456789ab"), "increment_d1c0285bed2d");
});

test("4.1 Increment: in the middle of a sentence, or on a line whose id is too long or too short, is not a pull request body's Increment line", (t) => {
  assert.equal(incrementOfBody(t, "Not this Increment: increment_0123456789ab.", "Increment: increment_d1c0285bed2d"), "increment_d1c0285bed2d", "mid-sentence");
  assert.equal(incrementOfBody(t, FOLLOW_UP, "Increment: increment_0123456789abc", "Increment: increment_0123456789a", "Increment: increment_d1c0285bed2d"), "increment_d1c0285bed2d", "13 and 11 hex digits");
});

test("4.1 in CI each pull request of the shared increment-lines table is judged as its branch's increment, else the one on its body's Increment line, else the first its body names", (t) => {
  for (const row of INCREMENT_LINES) {
    const env = { GITHUB_EVENT_PATH: pullRequestEvent(t, row.body) };
    assert.equal(capabilityList.incrementOf(row.branch, env), row.names?.increment ?? row.mentionedFirst, JSON.stringify(row));
  }
});

test("4.1 the refusal of a pull request naming no increment tells its author to write the line Increment: increment_<12 hex> in the body", (t) => {
  const decision = { run: false, reason: `branch ${cloudBranch} names no increment` };
  const { reason } = capabilityList.unnamedVerdict(decision, { GITHUB_EVENT_NAME: "pull_request", GITHUB_EVENT_PATH: eventFile(t, { pull_request: { body: "Fixes it.", user: { login: "a-person" } } }) });
  assert.match(reason, /\bline\b.*Increment: increment_<12 hex>|Increment: increment_<12 hex>.*\bline\b/);
  assert.match(reason, /\bbody\b/);
});

test("4.1 a pull request is Dependabot's when its event payload's author is dependabot[bot], and no other payload, or none readable, says so", (t) => {
  assert.equal(capabilityList.dependabots({ GITHUB_EVENT_PATH: eventFile(t, dependabotEvent) }), true);
  assert.equal(capabilityList.dependabots({ GITHUB_EVENT_PATH: eventFile(t, personEvent) }), false);
  assert.equal(capabilityList.dependabots({ GITHUB_EVENT_PATH: eventFile(t, { pull_request: { body: "No author." } }) }), false);
  assert.equal(capabilityList.dependabots({ GITHUB_EVENT_PATH: eventFile(t, { merge_group: { head_commit: { message: "Merge pull request #1 from dependabot/npm/x" } } }) }), false);
  assert.equal(capabilityList.dependabots({}), false, "no event payload");
  assert.equal(capabilityList.dependabots({ GITHUB_EVENT_PATH: path.join(tmpdir(), "capability-list-no-such-event.json") }), false, "an unreadable event payload");
});

test("4.1 in CI a pull request naming no increment on its branch or body fails, saying every pull request must name one, unless Dependabot opened it", (t) => {
  const decision = { run: false, reason: `branch ${cloudBranch} names no increment` };
  const person = capabilityList.unnamedVerdict(decision, { GITHUB_EVENT_NAME: "pull_request", GITHUB_EVENT_PATH: eventFile(t, personEvent) });
  assert.equal(person.fail, true);
  assert.match(person.reason, /pull request/);
  assert.match(person.reason, /increment/);
  assert.match(person.reason, /branch/);
  assert.match(person.reason, /body/);
  assert.equal(capabilityList.unnamedVerdict(decision, { GITHUB_EVENT_NAME: "pull_request" }).fail, true, "a pull request event with no readable payload is not Dependabot's");
  const bot = capabilityList.unnamedVerdict(decision, { GITHUB_EVENT_NAME: "pull_request", GITHUB_EVENT_PATH: eventFile(t, dependabotEvent) });
  assert.equal(bot.fail, false);
  assert.match(bot.reason, /Dependabot/i);
});

test("4.1 a decision naming no increment fails nothing outside a pull request event: not the merge queue's, not a push, not a local gate", (t) => {
  const decision = { run: false, reason: `branch ${cloudBranch} names no increment` };
  for (const env of [{ GITHUB_EVENT_NAME: "merge_group", GITHUB_EVENT_PATH: eventFile(t, personEvent) }, { GITHUB_EVENT_NAME: "push" }, {}]) {
    const verdict = capabilityList.unnamedVerdict(decision, env);
    assert.equal(verdict.fail, false, JSON.stringify(env));
    assert.equal(typeof verdict.reason, "string");
  }
});

test("4.48 in the merge queue the increment is the one the head commit's merge message names on its first line, and undefined when it names none or the event is not the queue's", (t) => {
  const group = (message) => ({ GITHUB_EVENT_NAME: "merge_group", GITHUB_EVENT_PATH: eventFile(t, { merge_group: { head_commit: { message } } }) });
  assert.equal(capabilityList.incrementOfMergeGroup(group("Merge pull request #1694 from storytree-ai/claude/increment-190aa44077b0-58ce52\n\nSome title")), "increment_190aa44077b0");
  assert.equal(capabilityList.incrementOfMergeGroup(group("Merge pull request #1695 from storytree-ai/claude/dazzling-jones-f96c61\n\nIncrement increment_ca8ba53211b7.")), undefined, "only the branch on the first line names it");
  assert.equal(capabilityList.incrementOfMergeGroup(group("Merge pull request #1696 from storytree-ai/dependabot/npm_and_yarn/pg-8.1.0")), undefined);
  assert.equal(capabilityList.incrementOfMergeGroup({ GITHUB_EVENT_NAME: "pull_request", GITHUB_EVENT_PATH: eventFile(t, { pull_request: { body: "increment_ca8ba53211b7", head: { ref: "claude/increment-ca8ba53211b7-f8f424" } } }) }), undefined);
  assert.equal(capabilityList.incrementOfMergeGroup({}), undefined, "no event payload");
});

test("4.1 the check runs on a cloud lane's pull request whose body names its increment, saying so, and is NOT RUN when the body names none", (t) => {
  const named = capabilityListFor("/nowhere", { GITHUB_HEAD_REF: cloudBranch, GITHUB_EVENT_PATH: pullRequestEvent(t, "Closes increment_d1c0285bed2d.") });
  assert.equal(named.run, true);
  assert.match(named.reason, /increment_d1c0285bed2d/);
  assert.match(named.reason, /body/);
  assert.deepEqual(capabilityListFor("/nowhere", { GITHUB_HEAD_REF: cloudBranch, GITHUB_EVENT_PATH: pullRequestEvent(t, "No increment here.") }), { run: false, reason: `branch ${cloudBranch} names no increment` });
  assert.deepEqual(capabilityListFor("/nowhere", { GITHUB_HEAD_REF: cloudBranch }), { run: false, reason: `branch ${cloudBranch} names no increment` });
});

test("4.1 a branch's checks lay over the pending changes of the increment its pull request's body names when the branch names none", async (t) => {
  const asked = [];
  const library = { projectTree: async (options) => (asked.push(options), tree) };
  const env = { GITHUB_EVENT_PATH: pullRequestEvent(t, "Increment increment_d1c0285bed2d.") };
  assert.equal(await branchTree(library, cloudBranch, env), tree);
  await branchTree(library, "claude/increment-ca8ba53211b7-f8f424", env);
  assert.deepEqual(asked, [{ pendingOf: "increment_d1c0285bed2d" }, { pendingOf: "increment_ca8ba53211b7" }]);
});
