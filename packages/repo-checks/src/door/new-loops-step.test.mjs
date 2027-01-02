import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, symlinkSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { removeTemp } from "@storytree/test-waits";

import { cloudBranch } from "../capability-list/testing/fixtures.mjs";
import { plannedLibrary, setEnv } from "../capability-list/testing/planned-library.mjs";
import { runGate } from "./gate.mjs";
import { gateSteps } from "./index.mjs";

const REPO = fileURLToPath(new URL("../../../..", import.meta.url));
const NAMED = "claude/increment-ca8ba53211b7-f8f424";
const PROGRAM = "packages/repo-checks/src/door/new-loops.mjs";
const RUN_PROGRAM = `node --import tsx ${PROGRAM}`;
const READY = "steps.settings.outputs.ready == 'true'";

function gateRoot(t, branch) {
  const root = mkdtempSync(path.join(tmpdir(), "new-loops-gate-"));
  const links = ["packages", "node_modules"].map((name) => [path.join(REPO, name), path.join(root, name)]);
  t.after(async () => {
    for (const [, link] of links) unlinkSync(link);
    await removeTemp(root);
  });
  const git = (...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...args], { cwd: root, stdio: "pipe" });
  git("init", "-q", "-b", branch);
  git("commit", "-q", "--allow-empty", "-m", "base");
  git("update-ref", "refs/remotes/origin/main", "HEAD");
  for (const [target, link] of links) symlinkSync(target, link, "junction");
  return root;
}

async function gate(root) {
  const calls = [];
  const output = [];
  const steps = async () => ({ parts: gateSteps, owners: gateSteps.map(() => "repo-checks"), graph: { "repo-checks": [] } });
  await runGate({ root, steps, partsOff: () => [], run: async (step) => (calls.push(step), 0), log: (line) => output.push(line) });
  return { ran: calls.filter((step) => ["check:capability-list", "check:new-loops"].includes(step)), table: output.at(-1) };
}

const row = (table) => table.split("\n").find((line) => line.includes("check:new-loops"))?.trim().replace(/\s+/g, " ");

const onBranch = (t, branch) => setEnv(t, { GITHUB_ACTIONS: "", GITHUB_EVENT_NAME: "", GITHUB_EVENT_PATH: "", GITHUB_HEAD_REF: branch });

test("13.15 · pnpm gate runs the new-loops door program as check:new-loops, after check:capability-list, on a branch that names its increment", async (t) => {
  onBranch(t, NAMED);

  const { ran, table } = await gate(gateRoot(t, NAMED));

  assert.deepEqual(ran, ["check:capability-list", "check:new-loops"], table);
  assert.deepEqual(gateSteps.find(({ name }) => name === "check:new-loops").command({ root: REPO }).args, ["--import", "tsx", PROGRAM]);
});

test("13.15 · pnpm gate runs check:new-loops on a cloud branch an increment is claimed on, and leaves it NOT RUN once no claim is held", async (t) => {
  const planned = await plannedLibrary(t);
  const increment = await planned.increment("Claimed");
  await planned.claimOn(increment, cloudBranch);
  onBranch(t, cloudBranch);
  const root = gateRoot(t, cloudBranch);

  const claimed = await gate(root);
  assert.deepEqual(claimed.ran, ["check:capability-list", "check:new-loops"], claimed.table);

  await planned.letGo(increment);
  const unclaimed = await gate(root);
  assert.deepEqual(unclaimed.ran, [], unclaimed.table);
  assert.match(row(unclaimed.table) ?? "", /^NOT RUN check:new-loops\b/, unclaimed.table);
});

const workflow = () => readFileSync(path.join(REPO, ".github/workflows/capability-list.yml"), "utf8");
const indentOf = (line) => line.length - line.trimStart().length;
const fieldOf = (step, key) => step.split("\n").map((line) => line.trim().replace(/^- /, "")).find((line) => line.startsWith(`${key}: `))?.slice(key.length + 2);

function blocks(text, opening) {
  const lines = text.split("\n");
  return lines.flatMap((line, at) => {
    if (!opening.test(line)) return [];
    let end = at + 1;
    while (end < lines.length && (lines[end].trim() === "" || indentOf(lines[end]) > indentOf(line))) end += 1;
    return [lines.slice(at, end).filter((each) => !each.trim().startsWith("#")).join("\n")];
  });
}

function requiredJob() {
  const job = blocks(workflow(), /^ {2}[\w-]+:$/).find((block) => /^ {4}name: capability list$/m.test(block));
  assert.ok(job, "capability-list.yml has a job named capability list");
  return { job, steps: blocks(job, /^\s*- (?:if|name|run|uses|id|env):/) };
}

function newLoopsStep() {
  const { job, steps } = requiredJob();
  const at = steps.findIndex((step) => step.includes(RUN_PROGRAM));
  assert.ok(at >= 0, `no step of CI's "capability list" job runs ${RUN_PROGRAM}`);
  return { job, steps, at, step: steps[at] };
}

test("13.15 · CI's required \"capability list\" job runs the same door program after the capability-list check, on a pull request and in the merge queue, even when that check failed, and its failure fails the job", () => {
  const { job, steps, at, step } = newLoopsStep();

  assert.match(workflow(), /^ {2}pull_request:$/m);
  assert.match(workflow(), /^ {2}merge_group:$/m);
  const list = steps.findIndex((each) => each.includes("packages/repo-checks/src/door/capability-list.mjs"));
  assert.ok(list >= 0 && list < at, "the step comes after the capability-list step");
  const condition = fieldOf(step, "if") ?? "";
  assert.match(condition, /!\s*cancelled\(\)|always\(\)|failure\(\)/, `runs after a failed step: if: ${condition}`);
  assert.ok(condition.includes(READY), condition);
  assert.doesNotMatch(condition, /github\.event/);
  assert.doesNotMatch(job, /continue-on-error/);
  assert.match(step, /PGPASSWORD: \$\{\{ secrets\.PLAN_PG_PASSWORD \}\}/);
  const home = step.includes("export STORYTREE_HOME=") ? step : steps.slice(0, at).find((each) => each.split("\n").some((line) => line.includes("STORYTREE_HOME=") && line.includes("GITHUB_ENV")));
  assert.ok(home, "the step, or an earlier one through GITHUB_ENV, gives the program its STORYTREE_HOME");
  const settings = home.split("\n").find((line) => line.includes('> "$STORYTREE_HOME/settings.json"')) ?? "";
  assert.ok(settings.includes("postgres://ci_plan_read@$BOX:5432/"), `the home's settings.json names the box and ci_plan_read:\n${home}`);
  assert.equal(fieldOf(home, "BOX"), "${{ steps.box.outputs.host }}");
  if (home === step) assert.ok(step.indexOf(settings) < step.indexOf(RUN_PROGRAM), "the settings are written before the program runs");
});

test("13.16 · a pull request from a fork, given no plan-read credentials, is told that neither its capability list nor its new loops were checked, and no check runs there", () => {
  const { steps } = requiredJob();
  const settings = steps.find((step) => fieldOf(step, "id") === "settings")?.split("\n") ?? [];
  const opens = settings.findIndex((line) => line.includes('"$FROM_FORK" = true ]; then'));
  const branch = settings.slice(opens + 1);
  const fork = opens < 0 ? "" : branch.slice(0, branch.findIndex((line) => ["else", "fi"].includes(line.trim()))).join("\n");

  assert.match(fork, /^\s*echo "not checked\b/, "the fork's branch of the settings step");
  assert.match(fork, /capability list/i);
  assert.match(fork, /new loops/i);
  assert.doesNotMatch(fork, /\bexit\b|ready=true/);
  const checks = steps.filter((step) => step.includes("packages/repo-checks/src/door/"));
  assert.equal(checks.length, 2);
  for (const step of checks) assert.ok((fieldOf(step, "if") ?? "").includes(READY), step);
});
